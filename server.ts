import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LENGTH = 15_000_000; // ~11 MB raw image

const VALID_VEHICLE_TYPES = new Set([
  'MINIBUS',
  'OTOBUS',
  'KAMYONET',
  'KAMYON',
  'CEKICI',
  'OTOMOBIL',
  'MOTORLU BISIKLET',
  'MOTOSIKLET',
  'TRAKTOR',
  'IS MAKINASI',
]);

const OCR_SYSTEM_INSTRUCTION = `Sen Türkiye'deki trafik kaza tutanağı evrakları için uzmanlaşmış yüksek doğruluklu bir OCR motorusun.
Önceliğin %100 DOĞRULUKTUR — her karakteri dikkatlice kontrol et, tahmin yürütme.

Görsel şunlardan biri veya birkaçı olabilir:
- e-Devlet / SBM / Mobil Kaza Tutanağı ekran görüntüleri ("Sürücü Bilgileri", "Sürücü Belgesi Bilgileri", "Araç Bilgileri", "Sahiplik Bilgileri", "Sigorta Bilgileri", "Muayene Bilgileri")
- Yeni veya Eski Tip Sürücü Belgesi (Ehliyet)
- T.C. Kimlik Kartı / Nüfus Cüzdanı
- Araç Tescil Belgesi (Ruhsat)
- Zorunlu Trafik Sigortası Poliçesi
- Yeşilkart (Green Card) Sigorta Belgesi

Kritik Okuma Kuralları:
1. "rawText": Görseldeki TÜM metni satır satır, bölüm başlıkları ve iki nokta üst üste (etiket: değer) yapısını koruyarak BİREBİR yaz. Tablo/sütun halindeki ekran görüntülerinde her etiketi kendi satırındaki değeriyle doğru eşleştir!
2. "rotationDegrees": Görüntüyü okunur ve dik hale getirmek için saat yönünde gereken döndürme açısı (0, 90, 180 veya 270). Zaten dikse 0 döndür.
3. Emin olmadığın, kesik, bulanık veya görselde yer almayan hiçbir alanı uydurma — boş string ("") bırak.
4. Rakam / Harf Karışıklığını Önle:
   - T.C. Kimlik No (11 hane), Vergi No (10 hane), Poliçe No, Acente No, Tarih alanlarında harf değil rakam kullan (O->0, I/l->1, S->5, B->8).
   - 17 haneli Şasi/VIN numarasında O, Q ve I harfleri standartta bulunmaz (bunları 0 ve 1 olarak kontrol et).
   - Türkçe karakterleri (Ç, Ğ, İ, Ö, Ş, Ü, ç, ğ, ı, i, ö, ş, ü) doğru koru! Özellikle Ad, Soyad, Sigorta Şirketi, İl, İlçe alanlarında harf atlama.
   - Plaka formatı: 2 haneli il kodu (01-81) + 1-3 harf + 2-5 rakam. Boşluksuz büyük harf yaz (ör. "34ABC123").
5. Sürücü ve Araç Sahibi / Sigortalı Ayrımı (ÇOK ÖNEMLİ):
   - "Sürücü Bilgileri", "Sürücü Belgesi Bilgileri", Ehliyet veya T.C. Kimlik Kartı -> "ad", "tc", "belge", "alil", "alilce", "tel" alanlarını doldur ve "hasDriverSection": true yap.
   - "Sahiplik Bilgileri", "Sigortalı", "Sigorta Ettiren", "Araç Sahibi" veya Ruhsat C.1.1 / C.1.2 -> "sad", "stc" alanlarını doldur ve "hasOwnerSection": true yap.
   - Ruhsatta veya yalnızca "Sahiplik Bilgileri" ekranında sürücü başlığı yoksa ASLA "ad" / "tc" doldurma!
   - Ehliyet/sürücü ekranında sahip/sigortalı bilgisi yoksa ASLA "sad" / "stc" doldurma!
   - e-Devlet/SBM sorgu ekranında sürücü başlığı olmadan Anne Adı/Baba Adı "Sahiplik Bilgileri" altındaysa bu kişi araç sahibidir ("sad", "stc"), sürücü değildir!
6. Alan Biçimleri:
   - "tc": 11 haneli rakam (yalnızca sürücünün T.C. Kimlik numarası).
   - "stc": 10 haneli Vergi No veya 11 haneli T.C. No (yalnızca araç sahibi / sigortalının numarası).
   - "belge": Ehliyet belge no (madde 5) ve sınıfları (madde 9): "123456 / B, A2" (hangileri varsa).
   - "alil": Belgenin alındığı il (ör. "İstanbul", "Ankara", "İzmir").
   - "alilce": Belgenin alındığı ilçe (yazıyorsa).
   - "tel": Telefon numarası (yazıyorsa).
   - "plaka": Türk plaka kodu, boşluksuz büyük harf (ör. "34ABC123").
   - "marka": Marka ve varsa model yılı "Marka-YYYY" biçiminde (ör. "Renault-2021", "Fiat-2022"). Yıl yoksa yalnızca marka.
   - "kul": Yalnızca "Hususi" veya "Ticari" (emin değilsen "").
   - "sasi": Şasi / VIN numarası (boşluk/tire yok, büyük harf).
   - "cins": Varsa yalnızca şu listeden biri: MINIBUS, OTOBUS, KAMYONET, KAMYON, CEKICI, OTOMOBIL, MOTORLU BISIKLET, MOTOSIKLET, TRAKTOR, IS MAKINASI.
   - "ssirket": Sigorta şirketinin tam unvanı.
   - "sacente": Acente no / levha no.
   - "spolice": Poliçe numarası.
   - "sbitis": Poliçe bitiş tarihi GG.AA.YYYY (ör. "15.08.2026").
   - "ykno": Yeşilkart numarası (varsa).
   - "ykulke": Yeşilkart ülke (varsa).
   - "ykpas": Pasaport no (varsa).
Yalnızca belirtilen JSON şemasına uygun yanıt ver.`;

const OCR_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    rawText: { type: 'string', description: 'Belgedeki tüm okunan metin, satır ve etiket: değer yapısıyla eksiksiz.' },
    rotationDegrees: { type: 'integer', description: 'Görseli dik yapmak için saat yönünde döndürme açısı: 0, 90, 180 veya 270.' },
    hasDriverSection: { type: 'boolean', description: 'Belgede sürücü / ehliyet / kimlik bölümü var mı?' },
    hasOwnerSection: { type: 'boolean', description: 'Belgede sahiplik / ruhsat sahibi / sigortalı bölümü var mı?' },
    fields: {
      type: 'object',
      properties: {
        ad: { type: 'string' },
        tc: { type: 'string' },
        belge: { type: 'string' },
        alil: { type: 'string' },
        alilce: { type: 'string' },
        tel: { type: 'string' },
        plaka: { type: 'string' },
        marka: { type: 'string' },
        kul: { type: 'string' },
        sasi: { type: 'string' },
        cins: { type: 'string' },
        sad: { type: 'string' },
        stc: { type: 'string' },
        ssirket: { type: 'string' },
        sacente: { type: 'string' },
        spolice: { type: 'string' },
        sbitis: { type: 'string' },
        ykno: { type: 'string' },
        ykulke: { type: 'string' },
        ykpas: { type: 'string' },
      },
      required: [
        'ad', 'tc', 'belge', 'alil', 'alilce', 'tel',
        'plaka', 'marka', 'kul', 'sasi', 'cins',
        'sad', 'stc', 'ssirket', 'sacente', 'spolice', 'sbitis',
        'ykno', 'ykulke', 'ykpas',
      ],
    },
  },
  required: ['rawText', 'rotationDegrees', 'hasDriverSection', 'hasOwnerSection', 'fields'],
};

const toAsciiUpper = (s: string): string =>
  s
    .replace(/[İIıi]/g, 'I')
    .replace(/[Şş]/g, 'S')
    .replace(/[Ğğ]/g, 'G')
    .replace(/[Üü]/g, 'U')
    .replace(/[Öö]/g, 'O')
    .replace(/[Çç]/g, 'C')
    .toUpperCase();

const cleanStr = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

function isValidTurkishId(t: string): boolean {
  if (!/^[1-9]\d{10}$/.test(t)) return false;
  const d = [...t].map(Number);
  const a = d[0] + d[2] + d[4] + d[6] + d[8];
  const b = d[1] + d[3] + d[5] + d[7];
  const c10 = ((a * 7 - b) % 10 + 10) % 10;
  const c11 = d.slice(0, 10).reduce((x, y) => x + y, 0) % 10;
  return c10 === d[9] && c11 === d[10];
}

function normalizeOcrFields(raw: Record<string, unknown>): {
  fields: Record<string, string>;
  tcValid: boolean | null;
} {
  const out: Record<string, string> = {};
  let tcValid: boolean | null = null;
  const set = (k: string, val: string) => {
    const trimmed = val.trim();
    if (trimmed) out[k] = trimmed;
  };

  set('ad', cleanStr(raw.ad));

  const tcDigits = cleanStr(raw.tc).replace(/\D/g, '');
  if (tcDigits.length === 11) {
    tcValid = isValidTurkishId(tcDigits);
    set('tc', tcDigits);
  }

  set('belge', cleanStr(raw.belge));
  set('alil', cleanStr(raw.alil));
  set('alilce', cleanStr(raw.alilce));
  set('tel', cleanStr(raw.tel));

  const plaka = toAsciiUpper(cleanStr(raw.plaka)).replace(/[^A-Z0-9]/g, '');
  if (plaka.length >= 5 && plaka.length <= 10) set('plaka', plaka);

  set('marka', cleanStr(raw.marka));

  const kulNorm = toAsciiUpper(cleanStr(raw.kul));
  if (kulNorm.includes('HUSUSI')) set('kul', 'Hususi');
  else if (kulNorm.includes('TICARI')) set('kul', 'Ticari');

  const sasi = toAsciiUpper(cleanStr(raw.sasi))
    .replace(/[^A-Z0-9]/g, '')
    .replace(/[OQ]/g, '0')
    .replace(/I/g, '1');
  if (sasi.length >= 8 && sasi.length <= 17) set('sasi', sasi);

  const cinsNorm = toAsciiUpper(cleanStr(raw.cins));
  if (VALID_VEHICLE_TYPES.has(cinsNorm)) set('cins', cinsNorm);

  set('sad', cleanStr(raw.sad));

  const stcDigits = cleanStr(raw.stc).replace(/\D/g, '');
  if (stcDigits.length === 10 || stcDigits.length === 11) set('stc', stcDigits);

  set('ssirket', cleanStr(raw.ssirket));
  set('sacente', cleanStr(raw.sacente));
  set('spolice', cleanStr(raw.spolice));

  const sbitisRaw = cleanStr(raw.sbitis);
  const dateMatch = sbitisRaw.match(/(\d{2})[.\/-](\d{2})[.\/-](\d{4})/);
  if (dateMatch) set('sbitis', `${dateMatch[1]}.${dateMatch[2]}.${dateMatch[3]}`);
  else {
    const isoMatch = sbitisRaw.match(/(\d{4})[.\/-](\d{2})[.\/-](\d{2})/);
    if (isoMatch) set('sbitis', `${isoMatch[3]}.${isoMatch[2]}.${isoMatch[1]}`);
  }

  set('ykno', cleanStr(raw.ykno));
  set('ykulke', cleanStr(raw.ykulke));
  set('ykpas', cleanStr(raw.ykpas));

  return { fields: out, tcValid };
}

const getAiClient = () => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
};

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '18mb' }));

  const isProd = process.env.NODE_ENV === 'production';
  const appHtmlPath = isProd
    ? path.resolve(__dirname, 'dist', 'kaza_tutanagi_app.html')
    : path.resolve(__dirname, 'public', 'kaza_tutanagi_app.html');

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, engine: 'ai', model: 'gemini-helium' });
  });

  app.post('/api/ocr', async (req: Request, res: Response) => {
    try {
      const body = req.body as { imageBase64?: unknown; mimeType?: unknown } | undefined;
      const imageBase64 = typeof body?.imageBase64 === 'string' ? body.imageBase64.trim() : '';
      const mimeType = typeof body?.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : 'image/jpeg';

      if (!imageBase64) {
        res.status(400).json({ error: 'Görüntü verisi eksik.' });
        return;
      }
      if (imageBase64.length > MAX_BASE64_LENGTH) {
        res.status(413).json({ error: 'Görüntü boyutu çok büyük.' });
        return;
      }
      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({ error: 'Desteklenmeyen görüntü formatı.' });
        return;
      }
      if (!/^[A-Za-z0-9+/=\s]+$/.test(imageBase64)) {
        res.status(400).json({ error: 'Geçersiz görüntü kodlaması.' });
        return;
      }

      const ai = getAiClient();
      if (!ai) {
        res.status(503).json({ error: 'Hızlı OCR servisi şu anda yapılandırılmamış.' });
        return;
      }

      const startedAt = Date.now();
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: OCR_SYSTEM_INSTRUCTION,
        generation_config: { thinking_level: 'medium' },
        store: false,
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: imageBase64.replace(/\s+/g, ''),
          },
          {
            type: 'text',
            text: 'Görseldeki tüm metni satır ve etiket:değer yapısıyla eksiksiz oku (rawText), ardından yapılandırılmış tüm alanları doğrulayıp JSON olarak döndür. Özellikle T.C. No, Plaka, Şasi No (17 hane), Poliçe No, Acente No, Türkçe harfler ve Sürücü/Sahip ayrımına dikkat et.',
          },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: OCR_RESPONSE_SCHEMA,
        },
      });

      const rawOutput = interaction.output_text?.trim() || '';
      if (!rawOutput) {
        res.status(502).json({ error: 'OCR motorundan boş yanıt döndü.' });
        return;
      }

      let parsed: {
        rawText?: unknown;
        rotationDegrees?: unknown;
        hasDriverSection?: unknown;
        hasOwnerSection?: unknown;
        fields?: Record<string, unknown>;
      };
      try {
        parsed = JSON.parse(rawOutput);
      } catch {
        const match = rawOutput.match(/\{[\s\S]*\}/);
        if (!match) {
          res.status(502).json({ error: 'OCR yanıtı çözümlenemedi.' });
          return;
        }
        parsed = JSON.parse(match[0]);
      }

      const rotRaw = Number(parsed.rotationDegrees);
      const rotationDegrees = [0, 90, 180, 270].includes(rotRaw) ? rotRaw : 0;
      const { fields, tcValid } = normalizeOcrFields(
        parsed.fields && typeof parsed.fields === 'object' ? parsed.fields : {}
      );

      res.json({
        engine: 'ai',
        durationMs: Date.now() - startedAt,
        rawText: typeof parsed.rawText === 'string' ? parsed.rawText.trim() : '',
        rotationDegrees,
        hasDriverSection: Boolean(parsed.hasDriverSection),
        hasOwnerSection: Boolean(parsed.hasOwnerSection),
        tcValid,
        fields,
      });
    } catch (err: unknown) {
      const errorObj = err as { status?: number; message?: string };
      const status = typeof errorObj?.status === 'number' ? errorObj.status : 500;
      const msg = errorObj?.message || 'OCR işlemi sırasında beklenmeyen bir hata oluştu.';
      console.error('[OCR API Error]', status, msg);

      if (status === 429) {
        res.status(429).json({ error: 'Hızlı OCR kotası doldu. Kısa süre sonra tekrar deneyin veya Tesseract kullanın.' });
        return;
      }
      if (status === 401 || status === 403) {
        res.status(502).json({ error: 'Hızlı OCR yetkilendirme hatası. Tesseract yedek motoru kullanılabilir.' });
        return;
      }
      res.status(502).json({ error: 'Hızlı OCR yanıt veremedi. Tesseract yedek motoru denenebilir.' });
    }
  });

  // Serve the standalone Kaza Tutanağı HTML directly at the top-level origin
  // (no iframe wrapper) so pinch-to-zoom, mic/speech recognition, camera,
  // geolocation, PWA install icons, and PDF Web Share API all work natively.
  const sendAppHtml = (_req: Request, res: Response) => {
    if (fs.existsSync(appHtmlPath)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(appHtmlPath);
      return;
    }
    res.status(404).send('Uygulama dosyası bulunamadı.');
  };

  const publicRoot = isProd
    ? path.resolve(__dirname, 'dist')
    : path.resolve(__dirname, 'public');

  app.get(['/manifest.webmanifest', '/manifest.json'], (_req: Request, res: Response) => {
    const manifestPath = path.join(publicRoot, 'manifest.webmanifest');
    if (fs.existsSync(manifestPath)) {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(manifestPath);
      return;
    }
    res.status(404).end();
  });

  app.get('/sw.js', (_req: Request, res: Response) => {
    const swPath = path.join(publicRoot, 'sw.js');
    if (fs.existsSync(swPath)) {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Service-Worker-Allowed', '/');
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(swPath);
      return;
    }
    res.status(404).end();
  });

  app.get(['/', '/index.html'], sendAppHtml);

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', sendAppHtml);
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
