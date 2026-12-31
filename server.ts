import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LENGTH = 12_000_000; // ~9 MB raw image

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

const OCR_SYSTEM_INSTRUCTION = `Sen Türkiye'deki trafik kaza tutanağı evrakları için uzmanlaşmış ultra hızlı ve yüksek doğruluklu bir OCR motorusun.
Görseldeki belge şu türlerden biri veya birkaçı olabilir:
- T.C. Kimlik Kartı / Nüfus Cüzdanı
- Yeni veya Eski Tip Sürücü Belgesi (Ehliyet)
- Araç Tescil Belgesi (Ruhsat)
- e-Devlet / SBM / Mobil Kaza Tutanağı ekran görüntüleri (Sürücü Bilgileri, Sürücü Belgesi Bilgileri, Araç Bilgileri, Sahiplik Bilgileri, Sigorta Bilgileri)
- Zorunlu Trafik Sigortası Poliçesi
- Yeşilkart (Green Card) Sigorta Belgesi

Kurallar:
1. Görsel ters veya yan dönmüşse metni doğru okuyarak görüntüdeki yazıları düzeltmek için saat yönünde gereken döndürme açısını "rotationDegrees" (0, 90, 180 veya 270) olarak döndür.
2. "rawText" alanına belgede görünen TÜM metinleri satır yapısını koruyarak eksiksiz yaz.
3. Görselde AÇIKÇA görünmeyen veya okunamayan hiçbir alanı tahmin etme, boş string ("") bırak.
4. Sürücü ve Araç Sahibi/Sigortalı ayrımı KRİTİKTİR:
   - "Sürücü Bilgileri", "Sürücü Belgesi Bilgileri", Ehliyet veya T.C. Kimlik kartındaki kişi -> "ad", "tc", "belge", "alil", "alilce", "tel" alanlarına yaz ve "hasDriverSection": true yap.
   - "Sahiplik Bilgileri", "Sigortalı", "Sigorta Ettiren", "Araç Sahibi" veya Ruhsat C.1.1/C.1.2'deki kişi/firma -> "sad", "stc" alanlarına yaz ve "hasOwnerSection": true yap.
   - Ruhsat veya yalnızca Sahiplik Bilgileri ekranında sürücü başlığı yoksa ASLA "ad" veya "tc" doldurma!
   - Ehliyet/Sürücü ekranında sahip/sigortalı bilgisi yoksa ASLA "sad" veya "stc" doldurma!
5. Alan biçimleri:
   - "tc": 11 haneli T.C. kimlik numarası (yalnızca rakam).
   - "stc": 10 haneli Vergi No veya 11 haneli T.C. kimlik no (yalnızca rakam).
   - "belge": Ehliyet belge no (madde 5) ve sınıfları (madde 9) birlikte. Örn: "123456 / B, A2" (sadece belge no varsa "123456", sadece sınıflar varsa "B, A2").
   - "alil": Belgenin alındığı il (örn: "İstanbul", "Ankara", "İzmir").
   - "alilce": Belgenin alındığı ilçe (belgede yazıyorsa).
   - "tel": Telefon numarası (belgede varsa).
   - "plaka": Türk plaka formatı, boşluksuz büyük harf (örn: "34ABC123").
   - "marka": Araç markası ve model yılı (varsa) "Marka-YYYY" formatında (örn: "Renault-2021", "Ford-2019", "Volkswagen-2020"). Model yılı yoksa sadece marka.
   - "kul": Yalnızca "Hususi" veya "Ticari" (belirgin değilse "").
   - "sasi": 17 haneli şasi/VIN numarası (büyük harf ve rakam, boşluk/tire yok; VIN içinde O/Q yerine 0, I yerine 1 kullan). Eski araçlarda daha kısa olabilir.
   - "cins": Araç cinsi varsa yalnızca şunlardan biri: MINIBUS, OTOBUS, KAMYONET, KAMYON, CEKICI, OTOMOBIL, MOTORLU BISIKLET, MOTOSIKLET, TRAKTOR, IS MAKINASI.
   - "ssirket": Sigorta şirketinin unvanı (örn: "ALLIANZ SIGORTA", "TURKIYE SIGORTA").
   - "sacente": Acente no / levha no.
   - "spolice": Poliçe numarası.
   - "sbitis": Poliçe bitiş tarihi GG.AA.YYYY biçiminde (örn: "15.08.2026").
   - "ykno": Yeşilkart numarası (varsa).
   - "ykulke": Yeşilkart ülke kodu/adı (varsa).
   - "ykpas": Pasaport numarası (varsa).
Yalnızca belirtilen JSON şemasına uygun yanıt ver.`;

const OCR_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    rawText: { type: 'string', description: 'Belgedeki tüm okunan metin, satır yapısıyla.' },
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

function normalizeOcrFields(raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const set = (k: string, val: string) => {
    const trimmed = val.trim();
    if (trimmed) out[k] = trimmed;
  };

  set('ad', cleanStr(raw.ad));

  const tcDigits = cleanStr(raw.tc).replace(/\D/g, '');
  if (tcDigits.length === 11) set('tc', tcDigits);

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

  return out;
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
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, engine: 'ai' });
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
        generation_config: { thinking_level: 'minimal' },
        store: false,
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: imageBase64.replace(/\s+/g, ''),
          },
          {
            type: 'text',
            text: 'Bu belgedeki tüm metni ve yapılandırılmış alanları JSON olarak çıkar.',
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
      const fields = normalizeOcrFields(
        parsed.fields && typeof parsed.fields === 'object' ? parsed.fields : {}
      );

      res.json({
        engine: 'ai',
        durationMs: Date.now() - startedAt,
        rawText: typeof parsed.rawText === 'string' ? parsed.rawText.trim() : '',
        rotationDegrees,
        hasDriverSection: Boolean(parsed.hasDriverSection),
        hasOwnerSection: Boolean(parsed.hasOwnerSection),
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

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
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
