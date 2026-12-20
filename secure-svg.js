import { SaxesParser } from 'saxes';

const elements = new Set('svg g path rect circle ellipse line polyline polygon defs linearGradient radialGradient stop clipPath mask text tspan title desc'.split(' '));
const attributes = new Set('id viewBox width height x y x1 y1 x2 y2 cx cy r rx ry d points fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset stroke-opacity opacity transform gradientUnits gradientTransform offset stop-color stop-opacity fx fy fr spreadMethod clip-path clip-rule mask maskUnits maskContentUnits font-size font-family font-weight text-anchor dominant-baseline preserveAspectRatio'.split(' '));
const paint = new Set(['fill','stroke','clip-path','mask']);
const escape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function cleanSvg(input) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 1024 * 1024) throw new Error('SVG 超过大小限制');
  const parser = new SaxesParser({ xmlns: true });
  let output = '', depth = 0, count = 0, seenRoot = false;
  const reject = () => { throw new Error('SVG 包含不支持的结构或属性'); };
  parser.on('doctype', reject);
  parser.on('processinginstruction', reject);
  parser.on('error', e => { throw e; });
  parser.on('opentag', tag => {
    if (++count > 20000 || ++depth > 64 || !elements.has(tag.local) || tag.prefix ||
        (tag.uri && tag.uri !== 'http://www.w3.org/2000/svg')) reject();
    if (depth === 1) {
      if (seenRoot || tag.local !== 'svg') reject();
      seenRoot = true;
    }
    output += '<' + tag.local;
    if (depth === 1) output += ' xmlns="http://www.w3.org/2000/svg"';
    for (const a of Object.values(tag.attributes)) {
      if (a.name === 'xmlns' && a.value === 'http://www.w3.org/2000/svg' && depth === 1) continue;
      if (a.name === 'xmlns:xlink' && a.value === 'http://www.w3.org/1999/xlink' && depth === 1) continue;
      if (a.prefix || a.uri || !attributes.has(a.local)) reject();
      const v = a.value;
      if (/[\\\u0000-\u001f]/.test(v) || /[<>@]/.test(v)) reject();
      if (/url\s*\(/i.test(v) && !(paint.has(a.local) && /^url\(#[A-Za-z_][\w.-]*\)$/.test(v))) reject();
      if (/(?:javascript|data|https?|file):/i.test(v)) reject();
      output += ' ' + a.local + '="' + escape(v) + '"';
    }
    output += '>';
  });
  parser.on('text', text => { if (depth) output += escape(text); else if (text.trim()) reject(); });
  parser.on('cdata', reject);
  parser.on('closetag', tag => { output += '</' + tag.local + '>'; depth--; });
  parser.write(input).close();
  if (!seenRoot || depth !== 0) reject();
  return output;
}
