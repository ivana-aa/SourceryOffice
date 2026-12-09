import { formatChineseFontSize, parseChineseFontSize } from './typography-ui.js';

export const FORMAT_LIBRARY_STORAGE_KEY = 'sourceryoffice.format-library.v1';
export const FORMAT_TEMPLATE_VERSION = 1;
export const MAX_CUSTOM_TEMPLATES = 50;

export const STYLE_ROLE_ORDER = Object.freeze(['title', 'heading1', 'heading2', 'heading3', 'body']);
export const REQUIRED_STYLE_ROLES = Object.freeze(['body', 'heading1']);
export const STYLE_ROLE_LABELS = Object.freeze({
  title: '文档标题',
  heading1: '一级标题',
  heading2: '二级标题',
  heading3: '三级标题',
  body: '正文',
});

export const ALIGNMENT_LABELS = Object.freeze({
  left: '左对齐',
  center: '居中',
  right: '右对齐',
  justify: '两端对齐',
});

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const UNSAFE_FONT_CHARS = /[\x00-\x1f\x7f;{}<>]/;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const SAFE_ID = /^[a-zA-Z0-9_-]{1,80}$/;

const STYLE_KEYS = Object.freeze([
  'cjkFont',
  'latinFont',
  'fontFamily',
  'fontSize',
  'bold',
  'italic',
  'underline',
  'alignment',
  'lineSpacing',
  'spaceBefore',
  'spaceAfter',
  'firstLineChars',
  'color',
]);

const STYLE_BOUNDS = Object.freeze({
  fontSize: [6, 96],
  lineSpacing: [0.5, 4],
  spaceBefore: [0, 144],
  spaceAfter: [0, 144],
  firstLineChars: [0, 10],
});

/**
 * Windows & project-available font catalog + fallback strategy.
 * Maps specialty/non-default Chinese and Latin font aliases to reliable local fonts
 * verified on Windows (SimSun, FangSong, SimHei, KaiTi, Microsoft YaHei, DengXian,
 * Times New Roman, Arial, Calibri, Cambria, Consolas).
 */
export const CJK_FONT_DISPLAY_NAMES = Object.freeze({
  SimSun: '宋体',
  FangSong: '仿宋',
  SimHei: '黑体',
  KaiTi: '楷体',
  'Microsoft YaHei': '微软雅黑',
  DengXian: '等线',
  STZhongsong: '华文中宋',
  STSong: '华文宋体',
  STKaiti: '华文楷体',
  STFangsong: '华文仿宋',
});

const CJK_FONT_ALIASES = new Map([
  ['宋体', { family: 'SimSun', fallbackFrom: null }],
  ['simsun', { family: 'SimSun', fallbackFrom: null }],
  ['nsimsun', { family: 'SimSun', fallbackFrom: 'NSimSun' }],
  ['新宋体', { family: 'SimSun', fallbackFrom: '新宋体' }],
  ['仿宋', { family: 'FangSong', fallbackFrom: null }],
  ['fangsong', { family: 'FangSong', fallbackFrom: null }],
  ['仿宋_gb2312', { family: 'FangSong', fallbackFrom: '仿宋_GB2312' }],
  ['fangsong_gb2312', { family: 'FangSong', fallbackFrom: 'FangSong_GB2312' }],
  ['黑体', { family: 'SimHei', fallbackFrom: null }],
  ['simhei', { family: 'SimHei', fallbackFrom: null }],
  ['楷体', { family: 'KaiTi', fallbackFrom: null }],
  ['kaiti', { family: 'KaiTi', fallbackFrom: null }],
  ['楷体_gb2312', { family: 'KaiTi', fallbackFrom: '楷体_GB2312' }],
  ['kaiti_gb2312', { family: 'KaiTi', fallbackFrom: 'KaiTi_GB2312' }],
  ['微软雅黑', { family: 'Microsoft YaHei', fallbackFrom: null }],
  ['microsoft yahei', { family: 'Microsoft YaHei', fallbackFrom: null }],
  ['microsoft yahei ui', { family: 'Microsoft YaHei', fallbackFrom: 'Microsoft YaHei UI' }],
  ['等线', { family: 'DengXian', fallbackFrom: null }],
  ['dengxian', { family: 'DengXian', fallbackFrom: null }],
  ['华文中宋', { family: 'STZhongsong', fallbackFrom: null }],
  ['stzhongsong', { family: 'STZhongsong', fallbackFrom: null }],
  ['方正小标宋简体', { family: 'SimSun', fallbackFrom: '方正小标宋简体' }],
  ['方正小标宋', { family: 'SimSun', fallbackFrom: '方正小标宋' }],
  ['fzxbsjw', { family: 'SimSun', fallbackFrom: 'FZXBSJW' }],
  ['fzxbsjw--gb1-0', { family: 'SimSun', fallbackFrom: 'FZXBSJW--GB1-0' }],
  ['fzxiaoBiaoSong-b05s', { family: 'SimSun', fallbackFrom: 'FZXiaoBiaoSong-B05S' }],
  ['方正仿宋_gbk', { family: 'FangSong', fallbackFrom: '方正仿宋_GBK' }],
  ['方正楷体_gbk', { family: 'KaiTi', fallbackFrom: '方正楷体_GBK' }],
  ['方正黑体_gbk', { family: 'SimHei', fallbackFrom: '方正黑体_GBK' }],
  ['苹方', { family: 'Microsoft YaHei', fallbackFrom: '苹方' }],
  ['pingfang sc', { family: 'Microsoft YaHei', fallbackFrom: 'PingFang SC' }],
  ['思源黑体', { family: 'Microsoft YaHei', fallbackFrom: '思源黑体' }],
  ['source han sans', { family: 'Microsoft YaHei', fallbackFrom: 'Source Han Sans' }],
  ['source han sans sc', { family: 'Microsoft YaHei', fallbackFrom: 'Source Han Sans SC' }],
  ['noto sans sc', { family: 'Microsoft YaHei', fallbackFrom: 'Noto Sans SC' }],
  ['思源宋体', { family: 'SimSun', fallbackFrom: '思源宋体' }],
  ['source han serif', { family: 'SimSun', fallbackFrom: 'Source Han Serif' }],
  ['source han serif sc', { family: 'SimSun', fallbackFrom: 'Source Han Serif SC' }],
  ['noto serif sc', { family: 'SimSun', fallbackFrom: 'Noto Serif SC' }],
  ['华文宋体', { family: 'SimSun', fallbackFrom: '华文宋体' }],
  ['stsong', { family: 'SimSun', fallbackFrom: 'STSong' }],
  ['华文仿宋', { family: 'FangSong', fallbackFrom: '华文仿宋' }],
  ['stfangsong', { family: 'FangSong', fallbackFrom: 'STFangsong' }],
  ['华文楷体', { family: 'KaiTi', fallbackFrom: '华文楷体' }],
  ['stkaiti', { family: 'KaiTi', fallbackFrom: 'STKaiti' }],
  ['华文细黑', { family: 'Microsoft YaHei', fallbackFrom: '华文细黑' }],
  ['stxihei', { family: 'Microsoft YaHei', fallbackFrom: 'STXihei' }],
  ['songti sc', { family: 'SimSun', fallbackFrom: 'Songti SC' }],
  ['heiti sc', { family: 'SimHei', fallbackFrom: 'Heiti SC' }],
  ['kaiti sc', { family: 'KaiTi', fallbackFrom: 'Kaiti SC' }],
]);

const LATIN_FONT_ALIASES = new Map([
  ['times new roman', { family: 'Times New Roman', fallbackFrom: null }],
  ['times', { family: 'Times New Roman', fallbackFrom: 'Times' }],
  ['arial', { family: 'Arial', fallbackFrom: null }],
  ['helvetica', { family: 'Arial', fallbackFrom: 'Helvetica' }],
  ['helvetica neue', { family: 'Arial', fallbackFrom: 'Helvetica Neue' }],
  ['calibri', { family: 'Calibri', fallbackFrom: null }],
  ['cambria', { family: 'Cambria', fallbackFrom: null }],
  ['consolas', { family: 'Consolas', fallbackFrom: null }],
  ['courier new', { family: 'Consolas', fallbackFrom: 'Courier New' }],
  ['segoe ui', { family: 'Arial', fallbackFrom: 'Segoe UI' }],
  ['inter', { family: 'Arial', fallbackFrom: 'Inter' }],
  ['georgia', { family: 'Times New Roman', fallbackFrom: 'Georgia' }],
]);

const ALLOWED_LOCAL_CJK = new Set(['SimSun', 'FangSong', 'SimHei', 'KaiTi', 'Microsoft YaHei', 'DengXian', 'STZhongsong']);
const ALLOWED_LOCAL_LATIN = new Set(['Times New Roman', 'Arial', 'Calibri', 'Cambria', 'Consolas']);

export function resolveFontFallback(rawName, kind = 'cjk') {
  if (typeof rawName !== 'string') throw new Error('字体名称必须为字符串');
  const trimmed = rawName.split(',')[0].trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed || trimmed.length > 100 || UNSAFE_FONT_CHARS.test(trimmed)) {
    throw new Error('字体名称无效或包含非法字符');
  }
  const key = trimmed.toLowerCase();
  if (kind === 'cjk') {
    const matched = CJK_FONT_ALIASES.get(key);
    if (matched) return { family: matched.family, fallbackFrom: matched.fallbackFrom };
    if (ALLOWED_LOCAL_CJK.has(trimmed)) return { family: trimmed, fallbackFrom: null };
    if (/仿宋|fangsong/i.test(trimmed)) return { family: 'FangSong', fallbackFrom: trimmed };
    if (/楷|kai/i.test(trimmed)) return { family: 'KaiTi', fallbackFrom: trimmed };
    if (/黑|hei|雅黑|yahei|sans|gothic|等线|deng/i.test(trimmed)) return { family: 'SimHei', fallbackFrom: trimmed };
    if (/宋|song|明|ming|serif/i.test(trimmed)) return { family: 'SimSun', fallbackFrom: trimmed };
    return { family: 'SimSun', fallbackFrom: trimmed };
  }
  const matched = LATIN_FONT_ALIASES.get(key);
  if (matched) return { family: matched.family, fallbackFrom: matched.fallbackFrom };
  if (ALLOWED_LOCAL_LATIN.has(trimmed)) return { family: trimmed, fallbackFrom: null };
  if (/mono|code|consola|courier/i.test(trimmed)) return { family: 'Consolas', fallbackFrom: trimmed };
  if (/sans|arial|helvet|calibri|segoe|inter/i.test(trimmed)) return { family: 'Arial', fallbackFrom: trimmed };
  return { family: 'Times New Roman', fallbackFrom: trimmed };
}

export function formatFontLabel(family) {
  return CJK_FONT_DISPLAY_NAMES[family] ? `${CJK_FONT_DISPLAY_NAMES[family]} (${family})` : family;
}

/**
 * Built-in three authoritative Chinese document formatting templates.
 * All fonts are directly renderable on Windows / SuperDoc with documented fallbacks.
 */
export const BUILTIN_FORMAT_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'builtin-gov-gbt9704',
    name: '党政机关公文',
    description: '依据 GB/T 9704-2012《党政机关公文格式》：正文三号仿宋、1.75倍行距（约28磅）、首行缩进2字符；一级黑体、二级楷体加粗、三级仿宋加粗。',
    builtin: true,
    source: '国家标准 GB/T 9704-2012《党政机关公文格式》（条款 7.3.1 / 7.3.3）',
    fontFallbackNote: '标准原标“方正小标宋简体 / 仿宋_GB2312 / 楷体_GB2312”在标准 Windows 环境分别回退为 SimSun（宋体）/ FangSong（仿宋）/ KaiTi（楷体），西文数字配 Times New Roman。',
    createdAt: 0,
    updatedAt: 0,
    styles: Object.freeze({
      title: Object.freeze({
        cjkFont: 'SimSun',
        latinFont: 'Times New Roman',
        fontSize: 22,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'center',
        lineSpacing: 1.5,
        spaceBefore: 0,
        spaceAfter: 16,
        firstLineChars: 0,
        color: '#000000',
      }),
      heading1: Object.freeze({
        cjkFont: 'SimHei',
        latinFont: 'Times New Roman',
        fontSize: 16,
        bold: false,
        italic: false,
        underline: false,
        alignment: 'left',
        lineSpacing: 1.75,
        spaceBefore: 6,
        spaceAfter: 0,
        firstLineChars: 2,
        color: '#000000',
      }),
      heading2: Object.freeze({
        cjkFont: 'KaiTi',
        latinFont: 'Times New Roman',
        fontSize: 16,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'left',
        lineSpacing: 1.75,
        spaceBefore: 0,
        spaceAfter: 0,
        firstLineChars: 2,
        color: '#000000',
      }),
      heading3: Object.freeze({
        cjkFont: 'FangSong',
        latinFont: 'Times New Roman',
        fontSize: 16,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'left',
        lineSpacing: 1.75,
        spaceBefore: 0,
        spaceAfter: 0,
        firstLineChars: 2,
        color: '#000000',
      }),
      body: Object.freeze({
        cjkFont: 'FangSong',
        latinFont: 'Times New Roman',
        fontSize: 16,
        bold: false,
        italic: false,
        underline: false,
        alignment: 'justify',
        lineSpacing: 1.75,
        spaceBefore: 0,
        spaceAfter: 0,
        firstLineChars: 2,
        color: '#000000',
      }),
    }),
  }),
  Object.freeze({
    id: 'builtin-academic-thesis',
    name: '中文学术论文',
    description: '依据 GB/T 7713.1-2006《学位论文编写规则》及清华大学/北京大学公开学位论文规范：正文小四宋体配 Times New Roman、1.5倍行距、首行缩进2字符；各级标题黑体分级。',
    builtin: true,
    source: 'GB/T 7713.1-2006《学位论文编写规则》及清华大学/北京大学公开学位论文格式规范',
    fontFallbackNote: '全部采用 Windows 标准预装字体 SimSun（宋体）、SimHei（黑体）、Times New Roman、Arial，并复用本机宋体标点轮廓修正。',
    createdAt: 0,
    updatedAt: 0,
    styles: Object.freeze({
      title: Object.freeze({
        cjkFont: 'SimHei',
        latinFont: 'Arial',
        fontSize: 18,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'center',
        lineSpacing: 1.5,
        spaceBefore: 12,
        spaceAfter: 18,
        firstLineChars: 0,
        color: '#000000',
      }),
      heading1: Object.freeze({
        cjkFont: 'SimHei',
        latinFont: 'Arial',
        fontSize: 16,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'center',
        lineSpacing: 1.5,
        spaceBefore: 18,
        spaceAfter: 12,
        firstLineChars: 0,
        color: '#000000',
      }),
      heading2: Object.freeze({
        cjkFont: 'SimHei',
        latinFont: 'Arial',
        fontSize: 14,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'left',
        lineSpacing: 1.5,
        spaceBefore: 12,
        spaceAfter: 6,
        firstLineChars: 0,
        color: '#000000',
      }),
      heading3: Object.freeze({
        cjkFont: 'SimHei',
        latinFont: 'Arial',
        fontSize: 12,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'left',
        lineSpacing: 1.5,
        spaceBefore: 6,
        spaceAfter: 4,
        firstLineChars: 0,
        color: '#000000',
      }),
      body: Object.freeze({
        cjkFont: 'SimSun',
        latinFont: 'Times New Roman',
        fontSize: 12,
        bold: false,
        italic: false,
        underline: false,
        alignment: 'justify',
        lineSpacing: 1.5,
        spaceBefore: 0,
        spaceAfter: 0,
        firstLineChars: 2,
        color: '#000000',
      }),
    }),
  }),
  Object.freeze({
    id: 'builtin-business-report',
    name: '中文商务报告',
    description: '参考公开高校及行业现代中文商务报告排版规范：微软雅黑配 Arial 无衬线体系，正文小四 12pt、1.35倍行距、段后留白 6pt，深蓝炭灰标题层次清晰。',
    builtin: true,
    source: '公开中文商务研究报告微软雅黑版式规范（高校经管实务与企业正式文稿标准）',
    fontFallbackNote: '全部采用 Windows 标准预装无衬线字体 Microsoft YaHei（微软雅黑）与 Arial，无需额外安装字体包。',
    createdAt: 0,
    updatedAt: 0,
    styles: Object.freeze({
      title: Object.freeze({
        cjkFont: 'Microsoft YaHei',
        latinFont: 'Arial',
        fontSize: 20,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'center',
        lineSpacing: 1.35,
        spaceBefore: 12,
        spaceAfter: 16,
        firstLineChars: 0,
        color: '#1A1A1A',
      }),
      heading1: Object.freeze({
        cjkFont: 'Microsoft YaHei',
        latinFont: 'Arial',
        fontSize: 15,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'left',
        lineSpacing: 1.35,
        spaceBefore: 14,
        spaceAfter: 6,
        firstLineChars: 0,
        color: '#1F3A5F',
      }),
      heading2: Object.freeze({
        cjkFont: 'Microsoft YaHei',
        latinFont: 'Arial',
        fontSize: 14,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'left',
        lineSpacing: 1.35,
        spaceBefore: 10,
        spaceAfter: 4,
        firstLineChars: 0,
        color: '#2B4C7E',
      }),
      heading3: Object.freeze({
        cjkFont: 'Microsoft YaHei',
        latinFont: 'Arial',
        fontSize: 12,
        bold: true,
        italic: false,
        underline: false,
        alignment: 'left',
        lineSpacing: 1.35,
        spaceBefore: 6,
        spaceAfter: 2,
        firstLineChars: 0,
        color: '#222222',
      }),
      body: Object.freeze({
        cjkFont: 'Microsoft YaHei',
        latinFont: 'Arial',
        fontSize: 12,
        bold: false,
        italic: false,
        underline: false,
        alignment: 'justify',
        lineSpacing: 1.35,
        spaceBefore: 0,
        spaceAfter: 6,
        firstLineChars: 0,
        color: '#222222',
      }),
    }),
  }),
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function parseNumberOrSize(key, value) {
  if (typeof value === 'number') return value;
  if (key === 'fontSize' && typeof value === 'string') {
    const parsed = parseChineseFontSize(value);
    if (parsed !== null) return parsed;
  }
  return NaN;
}

export function validateStyleSpec(raw, roleLabel, fallbacks = []) {
  if (!isPlainObject(raw)) {
    throw new Error(`${roleLabel} 样式定义必须为对象`);
  }
  const unknown = Object.keys(raw).filter(key => !STYLE_KEYS.includes(key));
  if (unknown.length) {
    throw new Error(`${roleLabel} 包含不支持的格式字段：${unknown.join(', ')}`);
  }

  const rawCjk = raw.cjkFont ?? raw.fontFamily;
  if (typeof rawCjk !== 'string' || !rawCjk.trim()) {
    throw new Error(`${roleLabel} 缺少有效的中文字体（cjkFont）`);
  }
  const resolvedCjk = resolveFontFallback(rawCjk, 'cjk');
  if (resolvedCjk.fallbackFrom) {
    fallbacks.push(`${roleLabel}中文字体“${resolvedCjk.fallbackFrom}”已回退为 ${formatFontLabel(resolvedCjk.family)}`);
  }

  const rawLatin = raw.latinFont ?? (raw.fontFamily && /^[A-Za-z0-9\s-]+$/.test(raw.fontFamily) ? raw.fontFamily : 'Times New Roman');
  const resolvedLatin = resolveFontFallback(rawLatin, 'latin');
  if (resolvedLatin.fallbackFrom) {
    fallbacks.push(`${roleLabel}西文字体“${resolvedLatin.fallbackFrom}”已回退为 ${resolvedLatin.family}`);
  }

  const fontSize = parseNumberOrSize('fontSize', raw.fontSize);
  if (!Number.isFinite(fontSize) || fontSize < STYLE_BOUNDS.fontSize[0] || fontSize > STYLE_BOUNDS.fontSize[1]) {
    throw new Error(`${roleLabel} 字号必须在 ${STYLE_BOUNDS.fontSize[0]}～${STYLE_BOUNDS.fontSize[1]} 磅之间`);
  }

  const lineSpacing = raw.lineSpacing === undefined ? 1.5 : Number(raw.lineSpacing);
  if (typeof raw.lineSpacing !== 'undefined' && typeof raw.lineSpacing !== 'number'
      || !Number.isFinite(lineSpacing) || lineSpacing < STYLE_BOUNDS.lineSpacing[0] || lineSpacing > STYLE_BOUNDS.lineSpacing[1]) {
    throw new Error(`${roleLabel} 行距必须在 ${STYLE_BOUNDS.lineSpacing[0]}～${STYLE_BOUNDS.lineSpacing[1]} 倍之间`);
  }

  const spaceBefore = raw.spaceBefore === undefined ? 0 : raw.spaceBefore;
  const spaceAfter = raw.spaceAfter === undefined ? 0 : raw.spaceAfter;
  const firstLineChars = raw.firstLineChars === undefined ? 0 : raw.firstLineChars;

  for (const [key, val, label] of [
    ['spaceBefore', spaceBefore, '段前间距'],
    ['spaceAfter', spaceAfter, '段后间距'],
    ['firstLineChars', firstLineChars, '首行缩进'],
  ]) {
    const [min, max] = STYLE_BOUNDS[key];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
      throw new Error(`${roleLabel} ${label}必须在 ${min}～${max} 之间`);
    }
  }

  const alignment = raw.alignment ?? 'left';
  if (!['left', 'center', 'right', 'justify'].includes(alignment)) {
    throw new Error(`${roleLabel} 对齐方式无效：${alignment}`);
  }

  for (const flag of ['bold', 'italic', 'underline']) {
    if (raw[flag] !== undefined && typeof raw[flag] !== 'boolean') {
      throw new Error(`${roleLabel} ${flag} 必须为布尔值`);
    }
  }

  const rawColor = raw.color ?? '#000000';
  if (typeof rawColor !== 'string' || !HEX_COLOR.test(rawColor.trim())) {
    throw new Error(`${roleLabel} 文字颜色必须为 #RRGGBB`);
  }

  return {
    cjkFont: resolvedCjk.family,
    latinFont: resolvedLatin.family,
    fontSize: Number(fontSize.toFixed(2)),
    bold: raw.bold ?? false,
    italic: raw.italic ?? false,
    underline: raw.underline ?? false,
    alignment,
    lineSpacing: Number(lineSpacing.toFixed(2)),
    spaceBefore: Number(spaceBefore.toFixed(2)),
    spaceAfter: Number(spaceAfter.toFixed(2)),
    firstLineChars: Number(firstLineChars.toFixed(2)),
    color: rawColor.trim().toUpperCase(),
  };
}

export function validateFormatTemplate(input, { allowBuiltin = false } = {}) {
  if (!isPlainObject(input)) {
    throw new Error('格式模板必须为有效对象');
  }
  const allowedTop = ['id', 'name', 'description', 'builtin', 'source', 'fontFallbackNote', 'createdAt', 'updatedAt', 'styles'];
  const unknownTop = Object.keys(input).filter(key => !allowedTop.includes(key));
  if (unknownTop.length) {
    throw new Error(`格式模板包含不支持的字段：${unknownTop.join(', ')}`);
  }

  if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 60 || CONTROL_CHARS.test(input.name)) {
    throw new Error('格式名称须为 1～60 个有效字符');
  }

  const description = input.description === undefined ? '' : input.description;
  if (typeof description !== 'string' || description.length > 240 || CONTROL_CHARS.test(description)) {
    throw new Error('格式说明须为 240 字以内的纯文本');
  }

  const builtin = Boolean(input.builtin);
  if (builtin && !allowBuiltin) {
    throw new Error('自定义格式不能标记为内置模板');
  }

  let id = input.id;
  if (id === undefined || id === null || id === '') {
    id = `custom-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
  }
  if (typeof id !== 'string' || !SAFE_ID.test(id)) {
    throw new Error('格式模板标识无效');
  }
  if (!allowBuiltin && id.startsWith('builtin-')) {
    throw new Error('自定义格式不能使用内置标识前缀');
  }

  if (!isPlainObject(input.styles)) {
    throw new Error('格式模板缺少 styles 样式层级定义');
  }
  const unknownRoles = Object.keys(input.styles).filter(role => !STYLE_ROLE_ORDER.includes(role));
  if (unknownRoles.length) {
    throw new Error(`格式模板包含不支持的样式层级：${unknownRoles.join(', ')}`);
  }
  for (const requiredRole of REQUIRED_STYLE_ROLES) {
    if (!Object.hasOwn(input.styles, requiredRole)) {
      throw new Error(`格式模板缺少必需的“${STYLE_ROLE_LABELS[requiredRole]}”样式定义`);
    }
  }

  const fallbacks = [];
  const styles = {};
  for (const role of STYLE_ROLE_ORDER) {
    if (Object.hasOwn(input.styles, role) && input.styles[role] != null) {
      styles[role] = validateStyleSpec(input.styles[role], STYLE_ROLE_LABELS[role], fallbacks);
    }
  }

  const source = typeof input.source === 'string' && !CONTROL_CHARS.test(input.source)
    ? input.source.trim().slice(0, 160)
    : 'custom';
  const now = Date.now();
  const createdAt = Number.isSafeInteger(input.createdAt) && input.createdAt >= 0 ? input.createdAt : now;
  const updatedAt = Number.isSafeInteger(input.updatedAt) && input.updatedAt >= 0 ? input.updatedAt : now;

  return {
    template: {
      id,
      name: input.name.trim(),
      description: description.trim(),
      builtin,
      source,
      createdAt,
      updatedAt,
      styles,
    },
    fallbacks: [...new Set(fallbacks)],
  };
}

export function parseAiFormatResponse(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('AI 未返回格式内容，请重试');
  }
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (!cleaned) {
    throw new Error('AI 返回内容为空，请重试');
  }
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('AI 返回的结果不是合法 JSON，已拦截');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('AI 返回的格式结构无效，已拦截');
  }
  if (parsed.error && typeof parsed.error === 'string') {
    throw new Error(parsed.error.trim().slice(0, 200) || 'AI 无法根据当前输入生成格式');
  }
  const candidate = isPlainObject(parsed.template) ? parsed.template : parsed;
  if (!isPlainObject(candidate.styles) || !Object.keys(candidate.styles).length) {
    throw new Error('AI 返回的格式缺少有效样式层级（至少需包含正文与一级标题）');
  }
  return validateFormatTemplate({
    name: candidate.name,
    description: candidate.description ?? '',
    source: candidate.source ?? 'ai',
    styles: candidate.styles,
  });
}

export function summarizeStyleSpec(spec) {
  const sizeLabel = formatChineseFontSize(spec.fontSize);
  const sizeText = sizeLabel && sizeLabel !== String(spec.fontSize)
    ? `${sizeLabel} (${spec.fontSize}pt)`
    : `${spec.fontSize}pt`;
  const cjk = CJK_FONT_DISPLAY_NAMES[spec.cjkFont] ?? spec.cjkFont;
  const parts = [
    `${cjk}/${spec.latinFont}`,
    sizeText,
    `${spec.lineSpacing}倍行距`,
    ALIGNMENT_LABELS[spec.alignment] ?? spec.alignment,
  ];
  if (spec.bold) parts.push('加粗');
  if (spec.italic) parts.push('斜体');
  if (spec.underline) parts.push('下划线');
  if (spec.firstLineChars > 0) parts.push(`首行缩进${spec.firstLineChars}字符`);
  if (spec.spaceBefore > 0 || spec.spaceAfter > 0) parts.push(`段前${spec.spaceBefore}pt/段后${spec.spaceAfter}pt`);
  return parts.join(' · ');
}

/**
 * Format Library Store:
 * - Always lists saved custom templates FIRST, before the 3 built-in templates.
 * - Persists custom templates to desktop host IPC (authoritative file) and/or localStorage.
 */
export function createFormatLibraryStore({ storage = null, host = null, onChange = () => {} } = {}) {
  let custom = [];

  function readStorage() {
    if (!storage) return [];
    try {
      const raw = storage.getItem(FORMAT_LIBRARY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (parsed?.version !== FORMAT_TEMPLATE_VERSION || !Array.isArray(parsed.custom)) return [];
      const validated = [];
      const seen = new Set();
      for (const item of parsed.custom.slice(0, MAX_CUSTOM_TEMPLATES)) {
        try {
          const { template } = validateFormatTemplate(item);
          if (!seen.has(template.id)) {
            seen.add(template.id);
            validated.push(template);
          }
        } catch {
          // Skip invalid entries without poisoning valid saved formats.
        }
      }
      return validated;
    } catch {
      return [];
    }
  }

  function writeStorage(list) {
    if (!storage) return;
    try {
      storage.setItem(FORMAT_LIBRARY_STORAGE_KEY, JSON.stringify({
        version: FORMAT_TEMPLATE_VERSION,
        custom: list,
      }));
    } catch {
      // Best-effort mirror in localStorage.
    }
  }

  custom = readStorage();

  function list() {
    // Custom templates ALWAYS appear before built-in templates.
    return [
      ...custom.map(item => structuredClone(item)),
      ...BUILTIN_FORMAT_TEMPLATES.map(item => structuredClone(item)),
    ];
  }

  async function refresh() {
    if (typeof host?.listFormatLibrary === 'function') {
      const remote = await host.listFormatLibrary();
      if (Array.isArray(remote)) {
        const validated = [];
        const seen = new Set();
        for (const item of remote.slice(0, MAX_CUSTOM_TEMPLATES)) {
          try {
            const { template } = validateFormatTemplate(item);
            if (!seen.has(template.id)) {
              seen.add(template.id);
              validated.push(template);
            }
          } catch {
            // Skip malformed items.
          }
        }
        custom = validated;
        writeStorage(custom);
        onChange(list());
      }
    }
    return list();
  }

  async function save(candidate) {
    const { template } = validateFormatTemplate(candidate);
    const now = Date.now();
    const record = { ...template, builtin: false, updatedAt: now };
    if (typeof host?.saveFormatLibraryItem === 'function') {
      const saved = await host.saveFormatLibraryItem(record);
      const { template: checked } = validateFormatTemplate(saved ?? record);
      const rest = custom.filter(item => item.id !== checked.id);
      if (rest.length >= MAX_CUSTOM_TEMPLATES) {
        throw new Error(`最多保存 ${MAX_CUSTOM_TEMPLATES} 套自定义格式`);
      }
      custom = [checked, ...rest];
      writeStorage(custom);
      onChange(list());
      return structuredClone(checked);
    }
    const rest = custom.filter(item => item.id !== record.id);
    if (rest.length >= MAX_CUSTOM_TEMPLATES) {
      throw new Error(`最多保存 ${MAX_CUSTOM_TEMPLATES} 套自定义格式`);
    }
    custom = [record, ...rest];
    writeStorage(custom);
    onChange(list());
    return structuredClone(record);
  }

  async function remove(id) {
    if (typeof id !== 'string' || id.startsWith('builtin-')) {
      throw new Error('内置格式不可删除');
    }
    if (typeof host?.removeFormatLibraryItem === 'function') {
      await host.removeFormatLibraryItem({ id });
    }
    custom = custom.filter(item => item.id !== id);
    writeStorage(custom);
    onChange(list());
    return true;
  }

  function get(id) {
    return list().find(item => item.id === id) ?? null;
  }

  return {
    list,
    get,
    refresh,
    save,
    remove,
    customCount: () => custom.length,
  };
}
