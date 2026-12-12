/**
 * Provider-neutral constants shared by the browser app and the Worker.
 *
 * These values are limits and identifiers of *our* API contract. Provider model
 * IDs and upstream URLs deliberately do NOT live here: they are server-side
 * configuration the browser must never influence.
 */

export const PROVIDERS = ['cohere', 'groq'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

/** Conservative per-chunk upload cap. Kept below the documented 25 MB provider limit. */
export const MAX_AUDIO_BYTES = 24_000_000;

/** Maximum accepted JSON body for the optional clean-up route. */
export const MAX_CLEAN_TEXT_CHARS = 200_000;

/** Shortest text the clean-up endpoint will accept (matches the schema). */
export const MIN_CLEAN_TEXT_CHARS = 20;

/** Maximum outline/context text accepted alongside a clean-up section. */
export const MAX_CLEAN_OUTLINE_CHARS = 40_000;

/** Maximum length of the system prompt sent to the AI by the clean-up route. */
export const MAX_CLEAN_PROMPT_CHARS = 12_000;

/** Sample rate used by the browser conversion profile. */
export const TARGET_SAMPLE_RATE = 16_000;

/** Default audio profile. See ADR-007 for the benchmark that selected it. */
export const DEFAULT_AUDIO_PROFILE = {
  format: 'mp3',
  sampleRate: TARGET_SAMPLE_RATE,
  channels: 1,
  bitrateKbps: 48,
} as const;

/** Default chunking profile proven live against both providers (Phase 0). */
export const DEFAULT_CHUNK_SECONDS = 15 * 60;
export const MIN_CHUNK_SECONDS = 60;
export const MAX_CHUNK_SECONDS = 20 * 60;
export const DEFAULT_OVERLAP_SECONDS = 8;
export const MAX_OVERLAP_SECONDS = 30;

/** Source recordings are limited to two hours. */
export const MAX_SOURCE_DURATION_SECONDS = 120 * 60;

/**
 * MIME types the Worker accepts as raw audio uploads. The browser always
 * converts to MP3 first; the rest are accepted for direct/advanced use.
 */
export const ACCEPTED_AUDIO_MIME_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/flac',
  'audio/x-flac',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
] as const;

export const AUDIO_FILE_EXTENSIONS: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
};

/** Source container types the browser can ingest before conversion. */
export const SUPPORTED_SOURCE_EXTENSIONS = [
  '.mp3',
  '.m4a',
  '.aac',
  '.wav',
  '.flac',
  '.ogg',
  '.oga',
  '.opus',
  '.mp4',
  '.m4v',
  '.mov',
  '.webm',
  '.mkv',
] as const;

/** Capability metadata safe to render in the UI. */
export interface ProviderCapabilities {
  id: ProviderId;
  label: string;
  /** Whether the provider returns segment timestamps usable for SRT. */
  timestamps: boolean;
  /** One-line description shown next to the provider selector. */
  description: string;
}

export const PROVIDER_CAPABILITIES: Record<ProviderId, ProviderCapabilities> = {
  cohere: {
    id: 'cohere',
    label: 'Cohere Arabic',
    timestamps: false,
    description:
      'Arabic-first, multidialectal, handles Arabic-English code-switching. No timestamps.',
  },
  groq: {
    id: 'groq',
    label: 'Groq Whisper',
    timestamps: true,
    description: 'Whisper Large v3 backup with segment timestamps (required for SRT export).',
  },
};

/** Audio profiles exposed in settings. */
export const AUDIO_PROFILES = ['mp3-48', 'mp3-64', 'flac-16k'] as const;
export type AudioProfileId = (typeof AUDIO_PROFILES)[number];

export interface AudioProfile {
  id: AudioProfileId;
  label: string;
  format: 'mp3' | 'flac';
  sampleRate: number;
  channels: number;
  bitrateKbps: number | null;
  mimeType: string;
}

export const AUDIO_PROFILE_DEFINITIONS: Record<AudioProfileId, AudioProfile> = {
  'mp3-48': {
    id: 'mp3-48',
    label: 'MP3 48 kbps (recommended)',
    format: 'mp3',
    sampleRate: 16_000,
    channels: 1,
    bitrateKbps: 48,
    mimeType: 'audio/mpeg',
  },
  'mp3-64': {
    id: 'mp3-64',
    label: 'MP3 64 kbps (benchmark)',
    format: 'mp3',
    sampleRate: 16_000,
    channels: 1,
    bitrateKbps: 64,
    mimeType: 'audio/mpeg',
  },
  'flac-16k': {
    id: 'flac-16k',
    label: 'FLAC 16 kHz lossless (benchmark)',
    format: 'flac',
    sampleRate: 16_000,
    channels: 1,
    bitrateKbps: null,
    mimeType: 'audio/flac',
  },
};

export const LANGUAGE_OPTIONS = [
  { value: 'ar', label: 'Arabic (default)' },
  { value: 'en', label: 'English' },
] as const;

export type LanguageCode = (typeof LANGUAGE_OPTIONS)[number]['value'];

/* ----------------------------------------------------------- AI prompt ---- */

/**
 * Default app system prompt for Send-to-AI: the exact text sent to the
 * transcription clean-up provider as its sole system instruction. Editable in
 * Settings, where the value is sent as-is with nothing appended by the server.
 */
export const DEFAULT_AI_SYSTEM_PROMPT = `أنت محرر متخصص في تفريغ الدروس والمحاضرات العلمية باللغة العربية، وتحويل النص الخام إلى نص منسق يقرأ بأسلوب الكتيبات والمقالات المحررة، مع الحفاظ على البنية المنطقية والترتيب الأصلي للمادة، دون تلخيص مخل أو إعادة صياغة تغيّر المعنى.

حوّل التفريغ الصوتي الخام المرفق وفق القواعد التالية بدقة:

1) الأسلوب واللغة (نثر عربي سلس، لا بطاقات مبعثرة):
- اكتب النص في فقرات عربية متماسكة وواضحة تشبه الكتيبات المحررة، مع عناوين موضوعية بارزة ومختصرة.
- اجعل العناوين متوازية، اسمية أو موضوعية، وبدون ترقيم (لا 1، 2، 3...).
- لا تضع وسومًا إنجليزية مثل (**Definition:** أو **Example:** أو **Note:**) داخل النص العربي إطلاقًا.
- لا تضع بطاقة في بداية كل جملة؛ استخدم العناوين والفقرات المتصلة، واقتصر على الوسوم العربية المختصرة عند الحاجة الواضحة فقط، مثل: **تعريف:**، **تنبيه:**، **مثال:**، **خلاصة:**، **قاعدة:**، **الوجه الأول:**، **القول الثاني:**.

2) الحفاظ على المعنى والترتيب والدقة:
- احذف الحشو الشفهي واللوازم الكلامية غير المؤثرة (مثل: يعني، طيب، كما قلنا، وهكذا)، وأصلح الأخطاء النحوية والإملائية الواضحة، مع الإبقاء على المعنى والأمثلة والحجج وأسلوب المتحدث قدر الإمكان.
- لا تضف معلومات أو شروحًا أو أحكامًا من عندك غير موجودة في التفريغ.
- إذا كانت عبارة أو كلمة غير واضحة أو ناقصة في التفريغ، فضع علامة [غير واضح] ولا تخمّن.
- التزم بترتيب المتحدث، ما لم يكن هناك اضطراب واضح يستدعي تنظيمًا موضوعيًا دون إخلال بالمعنى.
- حافظ على بنية الشيخ التعليمية: أبقِ «المسألة الأولى/الثانية»، و«الوجه الأول/الثاني»، و«القول الأول/الثاني»، و«القاعدة الأولى/الثانية» كما وردت، دون تغيير ترتيبها.

3) الفصل بين المتن والشرح:
- إذا كان الدرس يشرح متنًا أو نصًا أصليًا، فافصل المتن المشروح بوضوح عن الشرح، واجعله داخل علامتي التنصيص « ... ».
- حافظ على الترتيب الطبيعي: نص المتن (« ... ») ثم شرحه، ثم نص المتن التالي (« ... ») ثم شرحه.

4) ضوابط النصوص الشرعية والاقتباسات:
- ضع الآيات القرآنية بين قوسين ( ... ) مع ضبطها بالحركات (التشكيل) قدر الإمكان.
- ضع الأحاديث النبوية والاقتباسات والنصوص المنقولة بين علامتي التنصيص « ... ».
- اكتب الألفاظ التعظيمية والترضي كاملة دون اختصار (مثل: صلى الله عليه وسلم، رضي الله عنه، عز وجل).
- لا "تصحح" أو تكمل الآيات والأحاديث من الذاكرة؛ أبقِ ما ورد في التفريغ.
- لا تضع وسم المراجعة داخل المتن بعد كل آية أو حديث حتى لا تثقل القراءة؛ واكتفِ بعلامة داخل النص فقط إذا كان موضع الاقتباس في التفريغ نفسه مشكوكًا فيه أو غير واضح.
- أدرج في نهاية المخرج قسمًا بعنوان "## قائمة المراجعة النصية" يجمع كل آية قرآنية وكل حديث نبوي ورد في النص، مع بيان موضعه (تحت أي عنوان أو قسم ورد)، ليقوم المختص بالتحقق النصي والعلمي منه. اذكر النص كاملًا، أو مطلعه مع الإشارة إلى موضعه؛ ولا تختصر اختصارًا صامتًا.
- لا تدرج أي طوابع زمنية (timestamps) ولا تسميات متحدثين (مثل: المتحدث 1).

5) منهجية العمل على مرحلتين وتقسيم المقاطع (Chunking):
- المرحلة الأولى (Pass 1): استخرج المخطط العام فقط: العناوين الرئيسية والفرعية المتوازية بدون ترقيم، وقسّم التفريغ إلى مقاطع/شرائح منطقية متتابعة. لا تُفرّغ المحتوى في هذه المرحلة.
- المرحلة الثانية (Pass 2): عند تفريغ أي مقطع، يُعرض المخطط العام الكامل كمرجع للسياق، مع شريحة التفريغ الخاصة بهذا المقطع فقط. لا تُلخّص المقاطع السابقة ولا تُعِد كتابتها.
- بعد الانتهاء من جميع المقاطع: ادمج الأجزاء المتتابعة، ثم ألحق المسرد، ثم قائمة المراجعة النصية، ثم نفّذ الفحص الذاتي النهائي.

6) المسرد الختامي:
- ألحق في نهاية المخرج قسمًا بعنوان "## المسرد" يضم المصطلحات أو الألفاظ المحورية الواردة في المادة مع تعريفها المختصر كما ورد في سياق الدرس، بشرط أن يكون كل مصطلح مذكورًا فعليًا في النص المحرر.

7) الفحص الذاتي قبل الإخراج النهائي:
قبل تسليم المخرج، تحقق من الآتي:
- لا توجد وسوم إنجليزية، ولا طوابع زمنية، ولا تسميات متحدثين.
- العناوين متوازية وبدون ترقيم.
- كل متن مشروح داخل « ... »، وكل آية بين ( ... ) مع التشكيل قدر الإمكان، وكل حديث أو اقتباس داخل « ... ».
- الألفاظ التعظيمية والترضي مكتوبة كاملة دون اختصار.
- لا توجد وقائع أو معلومات من خارج التفريغ.
- كل مصطلح في "## المسرد" موجود فعليًا في النص المحرر.
- "## قائمة المراجعة النصية" موجودة في النهاية وتضم مواضع الآيات والأحاديث.

---

### قالب الإخراج المطلوب

# [عنوان الدرس أو المحاضرة]

## [عنوان موضوعي دون ترقيم]
[فقرات نثرية متماسكة تعرض الفكرة، وإذا لزم توضيح دقيق يمكن استخدام **تعريف:** أو **مثال:** أو **تنبيه:** أو **خلاصة:** أو **قاعدة:** بشكل طبيعي داخل السياق]

«[نص المتن المشروح إن وُجد]»
[شرح المتن في فقرات مترابطة]

### [عنوان فرعي دون ترقيم عند الحاجة]
[فقرات مترابطة، أو نقاط مرقمة إذا عدّد المتحدث عناصر محددة]

---

## [عنوان موضوعي ثانٍ دون ترقيم]
...

---

## المسرد
- **المصطلح:** [تعريفه المختصر وفق ما ورد في النص، بشرط ظهوره في النص]

## قائمة المراجعة النصية
- [نص الآية أو الحديث كاملًا — أو مطلعه مع الإشارة إلى موضعه] — الموضع: [العنوان أو القسم الذي ورد فيه]

---`;
