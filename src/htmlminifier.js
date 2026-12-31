import CleanCSS from 'clean-css';
import { decodeHTMLStrict, decodeHTML } from 'entities';
import RelateURL from 'relateurl';
import { minify as terser } from 'terser';

import { HTMLParser, endTagHead, fallback } from './htmlparser.js';
import TokenChain from './tokenchain.js';
import { replaceAsync } from './utils.js';

function isHtmlWhitespace(code) {
  // ' ', '\n', '\r', '\t', '\f'
  return code === 32 || code === 10 || code === 13 || code === 9 || code === 12;
}

function isHtmlWhitespaceOrNbsp(code) {
  return isHtmlWhitespace(code) || code === 160;
}

function trimWhitespace(str) {
  if (!str) {
    return str;
  }
  let start = 0;
  let end = str.length;
  while (start < end && isHtmlWhitespace(str.charCodeAt(start))) {
    start++;
  }
  while (end > start && isHtmlWhitespace(str.charCodeAt(end - 1))) {
    end--;
  }
  return start > 0 || end < str.length ? str.slice(start, end) : str;
}

function trimWhitespaceEnd(str) {
  let end = str.length;
  while (end > 0 && ' \n\r\t\f'.indexOf(str.charAt(end - 1)) !== -1) {
    end--;
  }
  return str.slice(0, end);
}

// Whether text ends in white space, without a pattern that tries every position of it
function endsWithWhitespace(str) {
  return str.length > 0 && /\s/.test(str.charAt(str.length - 1));
}

function collapseWhitespaceAll(str) {
  // Non-breaking space is specifically handled inside the replacer function here:
  return str && str.replace(/[ \n\r\t\f\xA0]+/g, function (spaces) {
    return spaces === '\t' ? '\t' : spaces.replace(/[^\xA0]+/g, ' ');
  });
}

function collapseWhitespace(str, options, trimLeft, trimRight, collapseAll) {
  let lineBreakBefore = ''; let lineBreakAfter = '';

  if (options.preserveLineBreaks) {
    let start = 0;
    let hasLineBreakBefore = false;
    while (start < str.length && isHtmlWhitespace(str.charCodeAt(start))) {
      const code = str.charCodeAt(start);
      if (code === 10 || code === 13) {
        hasLineBreakBefore = true;
      }
      start++;
    }
    if (hasLineBreakBefore) {
      lineBreakBefore = '\n';
      str = str.slice(start);
    }

    let end = str.length;
    let hasLineBreakAfter = false;
    while (end > 0 && isHtmlWhitespace(str.charCodeAt(end - 1))) {
      const code = str.charCodeAt(end - 1);
      if (code === 10 || code === 13) {
        hasLineBreakAfter = true;
      }
      end--;
    }
    if (hasLineBreakAfter) {
      lineBreakAfter = '\n';
      str = str.slice(0, end);
    }
  }

  if (trimLeft) {
    // Non-breaking space is specifically handled here:
    let start = 0;
    while (start < str.length && isHtmlWhitespaceOrNbsp(str.charCodeAt(start))) {
      start++;
    }
    if (start > 0) {
      const spaces = str.slice(0, start);
      const conservative = !lineBreakBefore && options.conservativeCollapse;
      let replacement;
      if (conservative && spaces === '\t') {
        replacement = '\t';
      } else {
        replacement = spaces.replace(/^[^\xA0]+/, '').replace(/[^\xA0]+/g, ' ') || (conservative ? ' ' : '');
      }
      str = replacement + str.slice(start);
    }
  }

  if (trimRight) {
    // Non-breaking space is specifically handled here:
    let end = str.length;
    while (end > 0 && isHtmlWhitespaceOrNbsp(str.charCodeAt(end - 1))) {
      end--;
    }
    if (end < str.length) {
      const spaces = str.slice(end);
      const conservative = !lineBreakAfter && options.conservativeCollapse;
      let replacement;
      if (conservative && spaces === '\t') {
        replacement = '\t';
      } else {
        let trimmedEnd = spaces.length;
        while (trimmedEnd > 0 && spaces.charCodeAt(trimmedEnd - 1) !== 160) {
          trimmedEnd--;
        }
        replacement = spaces.slice(0, trimmedEnd).replace(/[^\xA0]+/g, ' ') || (conservative ? ' ' : '');
      }
      str = str.slice(0, end) + replacement;
    }
  }

  if (collapseAll) {
    // strip non space whitespace then compress spaces to one
    str = collapseWhitespaceAll(str);
  }

  return lineBreakBefore + str + lineBreakAfter;
}

// non-empty tags that will maintain whitespace around them
const inlineTags = new Set(['a', 'abbr', 'acronym', 'b', 'bdi', 'bdo', 'big', 'button', 'cite', 'code', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'label', 'mark', 'math', 'nobr', 'object', 'q', 'rp', 'rt', 'rtc', 'ruby', 's', 'samp', 'select', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'svg', 'textarea', 'time', 'tt', 'u', 'var']);
// non-empty tags that will maintain whitespace within them
const inlineTextTags = new Set(['a', 'abbr', 'acronym', 'b', 'big', 'del', 'em', 'font', 'i', 'ins', 'kbd', 'mark', 'nobr', 'rp', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var']);
// self-closing tags that will maintain whitespace around them
const selfClosingInlineTags = new Set(['comment', 'img', 'input', 'wbr']);

function collapseWhitespaceSmart(str, prevTag, nextTag, options) {
  let trimLeft = prevTag && !selfClosingInlineTags.has(prevTag);
  if (trimLeft && !options.collapseInlineTagWhitespace) {
    trimLeft = prevTag.charAt(0) === '/' ? !inlineTags.has(prevTag.slice(1)) : !inlineTextTags.has(prevTag);
  }
  let trimRight = nextTag && !selfClosingInlineTags.has(nextTag);
  if (trimRight && !options.collapseInlineTagWhitespace) {
    trimRight = nextTag.charAt(0) === '/' ? !inlineTextTags.has(nextTag.slice(1)) : !inlineTags.has(nextTag);
  }
  return collapseWhitespace(str, options, trimLeft, trimRight, prevTag && nextTag);
}

function isConditionalComment(text) {
  return /^\[if\s[^\]]+]|\[endif]$/.test(text);
}

function isIgnoredComment(text, options) {
  for (let i = 0, len = options.ignoreCustomComments.length; i < len; i++) {
    if (options.ignoreCustomComments[i].test(text)) {
      return true;
    }
  }
  return false;
}

function isEventAttribute(attrName, options) {
  const patterns = options.customEventAttributes;
  if (patterns) {
    for (let i = patterns.length; i--;) {
      if (patterns[i].test(attrName)) {
        return true;
      }
    }
    return false;
  }
  return /^on[a-z]{3,}$/.test(attrName);
}

function canRemoveAttributeQuotes(value) {
  // https://mathiasbynens.be/notes/unquoted-attribute-values
  return /^[^ \t\n\f\r"'`=<>]+$/.test(value);
}

function attributesInclude(attributes, attribute) {
  for (let i = attributes.length; i--;) {
    if (attributes[i].name.toLowerCase() === attribute) {
      return true;
    }
  }
  return false;
}

function isAttributeRedundant(tag, attrName, attrValue, attrs) {
  attrValue = attrValue ? trimWhitespace(attrValue.toLowerCase()) : '';

  return (
    (tag === 'script' &&
      attrName === 'language' &&
      attrValue === 'javascript') ||

    (tag === 'form' &&
      attrName === 'method' &&
      attrValue === 'get') ||

    (tag === 'input' &&
      attrName === 'type' &&
      attrValue === 'text') ||

    (tag === 'script' &&
      attrName === 'charset' &&
      !attributesInclude(attrs, 'src')) ||

    (tag === 'a' &&
      attrName === 'name' &&
      attributesInclude(attrs, 'id')) ||

    (tag === 'area' &&
      attrName === 'shape' &&
      attrValue === 'rect')
  );
}

// https://mathiasbynens.be/demo/javascript-mime-type
// https://developer.mozilla.org/en/docs/Web/HTML/Element/script#attr-type
const executableScriptsMimetypes = new Set([
  'text/javascript',
  'text/ecmascript',
  'text/jscript',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'module'
]);

const keepScriptsMimetypes = new Set([
  'module'
]);

function isScriptTypeAttribute(attrValue = '') {
  attrValue = trimWhitespace(attrValue.split(/;/, 2)[0]).toLowerCase();
  return attrValue === '' || executableScriptsMimetypes.has(attrValue);
}

function keepScriptTypeAttribute(attrValue = '') {
  attrValue = trimWhitespace(attrValue.split(/;/, 2)[0]).toLowerCase();
  return keepScriptsMimetypes.has(attrValue);
}

function isExecutableScript(tag, attrs) {
  if (tag !== 'script') {
    return false;
  }
  for (let i = 0, len = attrs.length; i < len; i++) {
    const attrName = attrs[i].name.toLowerCase();
    if (attrName === 'type') {
      return isScriptTypeAttribute(attrs[i].value);
    }
  }
  return true;
}

function isStyleLinkTypeAttribute(attrValue = '') {
  attrValue = trimWhitespace(attrValue).toLowerCase();
  return attrValue === '' || attrValue === 'text/css';
}

function isStyleSheet(tag, attrs) {
  if (tag !== 'style') {
    return false;
  }
  for (let i = 0, len = attrs.length; i < len; i++) {
    const attrName = attrs[i].name.toLowerCase();
    if (attrName === 'type') {
      return isStyleLinkTypeAttribute(attrs[i].value);
    }
  }
  return true;
}

const isSimpleBoolean = new Set(['allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'compact', 'controls', 'declare', 'default', 'defaultchecked', 'defaultmuted', 'defaultselected', 'defer', 'disabled', 'enabled', 'formnovalidate', 'hidden', 'indeterminate', 'inert', 'ismap', 'itemscope', 'loop', 'multiple', 'muted', 'nohref', 'noresize', 'noshade', 'novalidate', 'nowrap', 'open', 'pauseonexit', 'readonly', 'required', 'reversed', 'scoped', 'seamless', 'selected', 'sortable', 'truespeed', 'typemustmatch', 'visible']);
const isBooleanValue = new Set(['true', 'false']);

function isBooleanAttribute(attrName, attrValue) {
  return isSimpleBoolean.has(attrName) || (attrName === 'draggable' && !isBooleanValue.has(attrValue));
}

function isUriTypeAttribute(attrName, tag) {
  return (
    (/^(?:a|area|link|base)$/.test(tag) && attrName === 'href') ||
    (tag === 'img' && /^(?:src|longdesc|usemap)$/.test(attrName)) ||
    (tag === 'object' && /^(?:classid|codebase|data|usemap)$/.test(attrName)) ||
    (tag === 'q' && attrName === 'cite') ||
    (tag === 'blockquote' && attrName === 'cite') ||
    ((tag === 'ins' || tag === 'del') && attrName === 'cite') ||
    (tag === 'form' && attrName === 'action') ||
    (tag === 'input' && (attrName === 'src' || attrName === 'usemap')) ||
    (tag === 'head' && attrName === 'profile') ||
    (tag === 'script' && (attrName === 'src' || attrName === 'for'))
  );
}

function isNumberTypeAttribute(attrName, tag) {
  return (
    (/^(?:a|area|object|button)$/.test(tag) && attrName === 'tabindex') ||
    (tag === 'input' && (attrName === 'maxlength' || attrName === 'tabindex')) ||
    (tag === 'select' && (attrName === 'size' || attrName === 'tabindex')) ||
    (tag === 'textarea' && /^(?:rows|cols|tabindex)$/.test(attrName)) ||
    (tag === 'colgroup' && attrName === 'span') ||
    (tag === 'col' && attrName === 'span') ||
    ((tag === 'th' || tag === 'td') && (attrName === 'rowspan' || attrName === 'colspan'))
  );
}

function isLinkType(tag, attrs, value) {
  if (tag !== 'link') {
    return false;
  }
  for (let i = 0, len = attrs.length; i < len; i++) {
    if (attrs[i].name === 'rel' && attrs[i].value === value) {
      return true;
    }
  }
}

function isMediaQuery(tag, attrs, attrName) {
  return attrName === 'media' && (isLinkType(tag, attrs, 'stylesheet') || isStyleSheet(tag, attrs));
}

const srcsetTags = new Set(['img', 'source']);
const reSrcsetDescriptor = /^(?:[1-9][0-9]*w|[0-9]+(?:\.[0-9]+)?x)$/;

function isSrcset(attrName, tag) {
  return attrName === 'srcset' && srcsetTags.has(tag);
}

// Split a `srcset` value at commas with white space before or after them (as
// `/\s+,\s*|\s*,\s+/` does), without a regex that rescans long runs of white space
function splitSrcset(str, includeSeparators) {
  const parts = [];
  let pos = 0;
  let searchFrom = 0;

  while (searchFrom < str.length) {
    const commaIndex = str.indexOf(',', searchFrom);
    if (commaIndex === -1) {
      break;
    }

    let sepStart = commaIndex;
    while (sepStart > pos && /\s/.test(str[sepStart - 1])) {
      sepStart--;
    }

    let sepEnd = commaIndex + 1;
    while (sepEnd < str.length && /\s/.test(str[sepEnd])) {
      sepEnd++;
    }

    if (sepStart < commaIndex || sepEnd > commaIndex + 1) {
      parts.push(str.slice(pos, sepStart));
      if (includeSeparators) {
        parts.push(str.slice(sepStart, sepEnd));
      }
      pos = sepEnd;
      searchFrom = sepEnd;
    } else {
      searchFrom = commaIndex + 1;
    }
  }

  parts.push(str.slice(pos));
  return parts;
}

// Split the descriptor off a `srcset` candidate (as `/\s+([1-9][0-9]*w|[0-9]+(?:\.[0-9]+)?x)$/`
// does), returning the URL, the descriptor with the white space before it, and the descriptor
function splitSrcsetDescriptor(candidate) {
  let tokenStart = candidate.length;
  while (tokenStart > 0 && !/\s/.test(candidate[tokenStart - 1])) {
    tokenStart--;
  }
  if (tokenStart > 0 && tokenStart < candidate.length) {
    const lastChar = candidate[candidate.length - 1];
    if (lastChar === 'w' || lastChar === 'x') {
      const descriptor = candidate.slice(tokenStart);
      if (reSrcsetDescriptor.test(descriptor)) {
        let wsStart = tokenStart;
        while (wsStart > 0 && /\s/.test(candidate[wsStart - 1])) {
          wsStart--;
        }
        return [candidate.slice(0, wsStart), candidate.slice(wsStart), descriptor];
      }
    }
  }
  return [candidate, '', ''];
}

// Named character references that HTML resolves without a semicolon
const legacyReferenceNames = 'Iacute|aacute|uacute|plusmn|Otilde|otilde|agrave|Agrave|Yacute|yacute|Oslash|oslash|atilde|Atilde|brvbar|ccedil|Ccedil|Ograve|curren|divide|eacute|Eacute|ograve|Oacute|egrave|Egrave|Ugrave|frac12|frac14|frac34|ugrave|oacute|iacute|Ntilde|ntilde|Uacute|middot|igrave|Igrave|iquest|Aacute|cedil|laquo|micro|iexcl|Icirc|icirc|acirc|Ucirc|Ecirc|ocirc|Ocirc|ecirc|ucirc|Aring|aring|AElig|aelig|acute|pound|raquo|Acirc|times|THORN|szlig|thorn|COPY|auml|ordf|ordm|Uuml|macr|uuml|Auml|ouml|Ouml|para|nbsp|euml|quot|QUOT|Euml|yuml|cent|sect|copy|sup1|sup2|sup3|iuml|Iuml|ETH|shy|reg|not|yen|amp|AMP|REG|uml|eth|deg|gt|GT|LT|lt';
// Ampersands text would read as starting a reference, for `&amp` to precede
const reLegacyEntities = new RegExp('&((?:' + legacyReferenceNames + ')(?!;)|[0-9a-zA-Z]+;|#[0-9]|#[xX][0-9a-fA-F])', 'g');
// Ampersands an attribute value would read as starting a reference (which a legacy name
// followed by `=` or an alphanumeric does not)
const reAmpReferenceAttr = new RegExp('&(?=(?:' + legacyReferenceNames + ')(?![=0-9a-zA-Z])|[0-9a-zA-Z]+;|#[0-9]|#[xX][0-9a-fA-F])', 'g');
// References an attribute value resolves
const reReferenceAttr = new RegExp('&(?:#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[0-9a-zA-Z]+;|(?:' + legacyReferenceNames + ')(?![=0-9a-zA-Z]))', 'g');
const reReference = /&#?[0-9a-z]+;?/gi;

/**
 * Decode the character references in an attribute value as browsers do: unlike with
 * `decodeHTMLStrict`, also those without a semicolon, but unlike with `decodeHTML`, not
 * a legacy name followed by `=` or an alphanumeric
 * @param {string} value - Attribute value, as written
 */
function decodeHTMLAttribute(value) {
  return value.replace(reReferenceAttr, function (reference) {
    return reference.charAt(reference.length - 1) === ';' ? decodeHTMLStrict(reference) : decodeHTML(reference);
  });
}

// The scheme and host a browser ends up with for a URL in the markup
function resolveOrigin(url, site, ignoreWww) {
  const { protocol, host } = new URL(decodeHTMLAttribute(url), site);
  return protocol + '//' + (ignoreWww ? host.replace(/^www\./, '') : host);
}

// What custom fragments may render as that bears on the scheme and host of a URL
const fragmentRenderings = ['', '/', '//', 'javascript:'];

/**
 * Whether a shortened URL leads to the scheme and host the URL it comes from does, also with
 * custom fragment placeholders in it rendered as whatever they may stand for
 * @param {string} url - URL, shortened
 * @param {string} text - URL, as written
 * @param {{site: string, ignore_www: boolean}} relateUrlOptions
 * @param {string[]} fragmentMarkers - Markers of the custom fragment placeholders in use
 */
function keepsOrigin(url, text, relateUrlOptions, fragmentMarkers) {
  const { site, ignore_www: ignoreWww } = relateUrlOptions;
  const markers = fragmentMarkers.filter(function (marker) {
    return text.indexOf(marker) !== -1;
  });
  if (!markers.length) {
    return resolveOrigin(url, site, ignoreWww) === resolveOrigin(text, site, ignoreWww);
  }
  const placeholder = new RegExp('(' + markers.join('|') + ')[0-9]+\\1', 'g');
  const rendered = function (value, rendering) {
    try {
      return resolveOrigin(value.replace(placeholder, rendering), site, ignoreWww);
    } catch (err) {
      // Not a URL once rendered so
      return null;
    }
  };
  return fragmentRenderings.every(function (rendering) {
    return rendered(url, rendering) === rendered(text, rendering);
  });
}

/**
 * Escape the ampersands that browsers would read as starting a character reference
 * @param {string} value - Attribute value, decoded
 */
function escapeReferences(value) {
  return value && value.indexOf('&') !== -1 ? value.replace(reAmpReferenceAttr, '&amp;') : value;
}

// Template delimiters, so that escaped ones do not turn into template code: decoding character
// references as well as CSS and JavaScript escapes, folding strings, and removing what separates
// characters can all write delimiters the source does not have, as when `\x7b\x7b` becomes `{{`.
// Where that would happen, the source stays as written: escaping the output instead could break
// actual template code next to it

// What common template engines and server-side includes use, whether or not
// `ignoreCustomFragments` names it; opening delimiters decide, as closing ones have no meaning
// without them
const delimiterPairsDefault = [
  ['<%', '%>'],
  ['<?', '?>'],
  ['<#', '>'],
  ['<@', '>'],
  ['<!--#', '-->'],
  ['<!-- htmlmin:ignore -->', '<!-- htmlmin:ignore -->'],
  ['{{', '}}'],
  ['{%', '%}'],
  ['{#', '#}'],
  ['{!', '!}'],
  ['{$', '}'],
  ['${', '}'],
  ['#{', '}'],
  ['@{', '}'],
  ['*{', '}'],
  ['[[', ']]'],
  ['[(', ')]'],
  ['[%', '%]'],
  ['[#', ']']
];

const reRegExpSpecial = /[\\^$.*+?()[\]{}|]/g;
// Custom fragment patterns of literal delimiters around an any-character or negated-class body,
// as in `<%[\s\S]*?%>`
const reDelimitedPattern = /^(.*?)(?:\[\\s\\S\]|\[\\S\\s\]|\[\^\]|(\.)|\[\^((?:\\[^]|[^\]\\])+)\])(?:([*+])|\{(\d+)(?:,(\d*))?\})\?(.*)$/;
// Patterns starting with an opening delimiter from above (like the default for PHP); digits after
// `{` would make for a quantifier
const rePatternCovered = /^(?:<(?:\\?[%#@]|\\\?)|\\?\{(?:\\?[{%#!]|\\\$)|(?:\\?[#@]|\\[$*])\\?\{|\\\[(?:\\?[%#]|\\[[(]))(?![?*{\d])/;
// How long matches of custom fragments without literal delimiters are can't be known, while
// looking at all text before would take quadratic time, so text following more than this is
// always escaped
const reachPatterns = 200;

/**
 * Read a regular expression source as a literal string
 * @param {string} source
 * @returns {string|null} Null where the source is more than literal characters
 */
function toLiteral(source) {
  let literal = '';
  for (let i = 0; i < source.length; i++) {
    const char = source.charAt(i);
    if (char === '\\') {
      const escaped = source.charAt(++i);
      const control = { n: '\n', t: '\t', r: '\r', f: '\f', v: '\v' }[escaped];
      if (!escaped || (!control && /[A-Za-z0-9]/.test(escaped))) {
        return null;
      }
      literal += control || escaped;
    } else if ('.*+?()[]{}|^$'.indexOf(char) !== -1) {
      return null;
    } else {
      literal += char;
    }
  }
  return literal;
}

/**
 * Whether a regular expression source has a `|` outside groups and classes, which lets a match
 * skip the rest
 * @param {string} source
 */
function hasTopLevelAlternation(source) {
  let depth = 0;
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const char = source.charAt(i);
    if (char === '\\') {
      i++;
    } else if (inClass) {
      inClass = char !== ']';
    } else if (char === '[') {
      inClass = true;
    } else if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth--;
    } else if (char === '|' && depth === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Template delimiters: the default ones and those `ignoreCustomFragments` names, how much of the
 * text before other text may form one with it (`reach`), and what custom fragments without
 * literal delimiters match (`patterns`, or null)
 * @param {RegExp[]} [patterns] - `ignoreCustomFragments`
 */
function createDelimiters(patterns) {
  const pairs = delimiterPairsDefault.slice();
  const others = [];
  (patterns || []).forEach(function (pattern) {
    const match = /^[gds]*$/.test(pattern.flags || '') ? reDelimitedPattern.exec(pattern.source) : null;
    const open = match && toLiteral(match[1]);
    const close = match && toLiteral(match[7]);
    if (open && close) {
      if (!pairs.some(function (pair) { return pair[0] === open && pair[1] === close; })) {
        pairs.push([open, close]);
      }
    } else if (!rePatternCovered.test(pattern.source) || hasTopLevelAlternation(pattern.source)) {
      others.push('(?:' + pattern.source + ')');
    }
  });
  const opener = new RegExp(pairs.map(function (pair) {
    return pair[0].replace(reRegExpSpecial, '\\$&');
  }).join('|'));
  const reach = Math.max(others.length ? reachPatterns : 0, ...pairs.map(function (pair) {
    return pair[0].length - 1;
  }));
  return { pairs, opener, reach, patterns: others.length ? new RegExp(others.join('|'), 'g') : null };
}

// Count occurrences, overlapping ones included
function countOf(text, part) {
  let count = 0;
  for (let index = text.indexOf(part); index !== -1; index = text.indexOf(part, index + 1)) {
    count++;
  }
  return count;
}

function increment(counts, key) {
  counts.set(key, (counts.get(key) || 0) + 1);
}

// Whether anything is there more often than before
function holdsMore(before, after) {
  for (const [key, count] of after) {
    if (count > (before.get(key) || 0)) {
      return true;
    }
  }
  return false;
}

/**
 * What custom fragments without literal delimiters match, and how often
 * @param {string} text
 * @param {{patterns: RegExp|null}} delimiters
 * @param {function(string): string} [decode]
 * @param {Map<string, number>} [counts]
 */
function matchPatterns(text, delimiters, decode, counts) {
  counts = counts || new Map();
  if (delimiters.patterns) {
    text.replace(delimiters.patterns, function (match) {
      if (match) {
        increment(counts, decode ? decode(match.trim()) : match.trim());
      }
      return match;
    });
  }
  return counts;
}

/**
 * Whether text has template delimiters its source does not have, where all that may have happened
 * to it is that references were decoded and characters removed
 * @param {string} source
 * @param {string} output
 * @param {object} delimiters
 */
function formsDelimiters(source, output, delimiters) {
  if (source === output) {
    return false;
  }
  if (delimiters.opener.test(output) && delimiters.pairs.some(function (pair) {
    return countOf(output, pair[0]) > countOf(source, pair[0]);
  })) {
    return true;
  }
  const matches = matchPatterns(output, delimiters);
  return matches.size > 0 && holdsMore(matchPatterns(source, delimiters), matches);
}

// As `formsDelimiters`, for text that has every `<` escaped when written
function formsDelimitersEscaped(source, output, delimiters) {
  return formsDelimiters(source.replace(/</g, '&lt;'), output.replace(/</g, '&lt;'), delimiters);
}

/**
 * Whether text has template code its source does not have, where delimiters may also be gone, so
 * that counting them would not tell
 * @param {string} source
 * @param {string} output
 * @param {object} delimiters
 */
function formsTemplateCode(source, output, delimiters) {
  if (source === output) {
    return false;
  }
  const code = findTemplateCode([output], delimiters);
  return code.size > 0 && holdsMore(findTemplateCode([source], delimiters), code);
}

/**
 * Escape template delimiters in a value where all of them must come from escaped text, or leave
 * them where all of them must come from template code
 * @param {string} source - Attribute value, as written
 * @param {string} output - Attribute value, minified, with `&` escaped as needed
 * @param {object} delimiters
 * @param {function(string): string} decode
 * @returns {string|null} Null if there is no telling, or escaping is not possible
 */
function escapeDelimiters(source, output, delimiters, decode) {
  const holds = function (text) {
    return delimiters.opener.test(text) || matchPatterns(text, delimiters).size > 0;
  };
  if (!holds(output)) {
    return output;
  }
  if (holds(source)) {
    if (formsDelimiters(source, output, delimiters)) {
      return null;
    }
    const live = findTemplateCode([source], delimiters, decode);
    const all = findTemplateCode([decode(source)], delimiters);
    const code = findTemplateCode([output], delimiters, decode);
    return Array.from(code.keys()).every(function (key) {
      return (live.get(key) || 0) >= Math.max(1, all.get(key) || 0);
    }) ? output : null;
  }
  const escape = function (char) {
    return char === '<' ? '&lt;' : '&#' + char.codePointAt(0) + ';';
  };
  let escaped = output.replace(new RegExp('(?=' + delimiters.opener.source + ')[^&]', 'gu'), escape);
  if (delimiters.patterns) {
    escaped = escaped.replace(delimiters.patterns, function (match) {
      return match.replace(/[^\s&]/u, escape);
    });
  }
  // Escaping can break character references, or have no reference to use
  return holds(escaped) || decode(escaped) !== decode(output) ? null : escaped;
}

/**
 * Decode an attribute value except for what may be part of template delimiters
 * @param {string} value - Attribute value, as written
 * @param {object} delimiters
 */
function decodeAroundDelimiters(value, delimiters) {
  // Custom fragments without literal delimiters do not tell what they consist of
  if (delimiters.patterns) {
    return value;
  }
  const uid = uniqueId(value);
  const references = [];
  // The placeholders start and end so that they do not affect how references next to them are read
  const masked = value.replace(reReference, function (reference) {
    const char = decodeHTMLAttribute(reference);
    return delimiters.pairs.some(function (pair) { return pair[0].indexOf(char) !== -1; })
      ? '<' + uid + (references.push(reference) - 1) + '>'
      : reference;
  });
  return escapeReferences(decodeHTMLAttribute(masked)).replace(/\r/g, '&#13;')
    .replace(new RegExp('<' + uid + '([0-9]+)>', 'g'), function (match, index) {
      return references[+index] === undefined ? match : references[+index];
    });
}

/**
 * Escape the start of text that would form a template delimiter with the text it now follows,
 * or might, where that is too long to tell
 * @param {string} before - As much of it as `reach` tells, and one more character if there is any
 * @param {string} text
 * @param {object} delimiters
 * @param {RegExp} reUnescapable - What the start of the text cannot have escaped
 */
function escapeJunction(before, text, delimiters, reUnescapable) {
  const forms = function (after) {
    const joined = before + after.slice(0, delimiters.reach);
    return delimiters.pairs.some(function (pair) {
      const start = joined.lastIndexOf(pair[0], before.length - 1);
      return start !== -1 && start + pair[0].length > before.length;
    }) || (delimiters.patterns !== null &&
      holdsMore(matchPatterns(after, delimiters, null, matchPatterns(before, delimiters)), matchPatterns(before + after, delimiters)));
  };
  if (!(delimiters.patterns && before.length > delimiters.reach) && !forms(text)) {
    return text;
  }
  const unescapable = reUnescapable.exec(text);
  const start = unescapable ? unescapable[0].length : 0;
  const code = text.codePointAt(start);
  const escaped = code === undefined ? text : text.slice(0, start) + '&#' + code + ';' + text.slice(start + (code > 0xFFFF ? 2 : 1));
  // Delimiters may end in what cannot be escaped, or hold references themselves, so something has
  // to separate them
  return forms(escaped) || formsDelimiters(text, escaped, delimiters) ? '<!---->' + text : escaped;
}

// Minifiers change how code in literals is escaped, so it is compared with its escapes decoded
function decodeEscapesCSS(text) {
  return text.indexOf('\\') === -1 ? text : text.replace(/\\(?:([0-9a-f]{1,6})\s?|(\n)|([^]))/gi, function (match, code, lineBreak, char) {
    return code ? toCharacter(parseInt(code, 16)) : lineBreak ? '' : char;
  });
}

const escapesJS = { 0: '\0', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\n': '' };

function decodeEscapesJS(text) {
  return text.indexOf('\\') === -1 ? text : text.replace(/\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|u\{([0-9a-f]+)\}|([^]))/gi, function (match, hex, unicode, codePoint, char) {
    if (char === undefined) {
      return toCharacter(parseInt(hex || unicode || codePoint, 16));
    }
    return Object.prototype.hasOwnProperty.call(escapesJS, char) ? escapesJS[char] : char;
  });
}

function toCharacter(code) {
  return code <= 0x10FFFF ? String.fromCodePoint(code) : String.fromCharCode(0xFFFD);
}

/**
 * What template engines would read as template code in literals, each piece up to its closing
 * delimiter, or the end of the literal, and how often
 * @param {string[]} literals
 * @param {object} delimiters
 * @param {function(string): string} [decode]
 * @returns {Map<string, number>}
 */
function findTemplateCode(literals, delimiters, decode) {
  decode = decode || identity;
  const found = new Map();
  literals.forEach(function (literal) {
    matchPatterns(literal, delimiters, decode, found);
    if (!delimiters.opener.test(literal)) {
      return;
    }
    delimiters.pairs.forEach(function (pair) {
      let start = literal.indexOf(pair[0]);
      while (start !== -1) {
        const closeStart = literal.indexOf(pair[1], start + pair[0].length);
        const end = closeStart === -1 ? literal.length : closeStart + pair[1].length;
        increment(found, decode(literal.slice(start, end)));
        start = literal.indexOf(pair[0], end);
      }
    });
  });
  return found;
}

/**
 * Whether escaped template code is gone where the same code is live, so that it may be what was
 * escaped: counting live code alone does not tell when the minifier also removed some
 * @param {string[]} before
 * @param {string[]} after
 * @param {function(string): string} decode
 * @param {function(string[], function(string): string=): Map<string, number>} find
 * @param {boolean} [joins] - Whether to also take what is spread across texts as escaped
 */
function revealsEscaped(before, after, decode, find, joins) {
  const live = find(after, decode);
  if (!live.size) {
    return false;
  }
  const liveBefore = find(before, decode);
  const findAll = function (texts) {
    const decoded = texts.map(decode);
    return find(joins ? [decoded.join('')] : decoded);
  };
  const all = findAll(after);
  const allBefore = findAll(before);
  for (const [key, count] of live) {
    const escapedBefore = (allBefore.get(key) || 0) - (liveBefore.get(key) || 0);
    if (escapedBefore > Math.max(0, (all.get(key) || 0) - count)) {
      return true;
    }
  }
  return false;
}

// Comments after an escape, which minifying removes
const reEscapeComments = /(\\(?:[\da-f]{1,6}\s?|[^]))(?:\/\*[^]*?(?:\*\/|$))+/gi;

/**
 * Whether CSS has template delimiters its source does not have outside of strings and URLs, as in
 * custom properties, where they are only counted, as whitespace in template code may change
 * @param {string} source
 * @param {string} output
 * @param {object} delimiters
 */
function formsDelimitersInNames(source, output, delimiters) {
  // `<` before other characters is nothing CSS uses
  if (delimiters.pairs.some(function (pair) {
    return pair[0].charAt(0) === '<' && countOf(output, pair[0]) > countOf(source, pair[0]);
  })) {
    return true;
  }
  // Comments may have separated others, while whitespace does not count, as in `.a\{ {`
  if (source.indexOf('/*') !== -1) {
    // Ordinary CSS holds `*{`, and `{#` without its closing delimiter (`@media print{#a{`)
    const others = Object.assign({}, delimiters, {
      pairs: delimiters.pairs.filter(function (pair) {
        return pair[0] !== '*{' && (pair[0] !== '{#' || output.indexOf('#}') !== -1);
      })
    });
    if (formsDelimiters(source, output, others) &&
      formsDelimiters(source.replace(/\s+/g, ''), output.replace(/\s+/g, ''), others)) {
      return true;
    }
  }
  if (source.indexOf('\\') === -1) {
    return false;
  }
  return revealsEscaped([source], [output], function (css) {
    return decodeEscapesCSS(css.replace(reEscapeComments, '$1'));
  }, function (texts) {
    const css = texts[0] || '';
    const counts = matchPatterns(css, delimiters, function () { return ''; });
    delimiters.pairs.forEach(function (pair) {
      const count = countOf(css, pair[0]);
      if (count) {
        counts.set(pair[0], count);
      }
    });
    return counts;
  });
}

const reUrlOpen = /url\(\s*/iy;

/**
 * What strings and unquoted URLs in CSS hold, as written
 * @param {string} source
 * @returns {string[]}
 */
function findLiteralsCSS(source) {
  const literals = [];
  for (let i = 0; i < source.length; i++) {
    const char = source.charAt(i);
    if (char === '\\' && source.charAt(i + 1) !== '\n') {
      // An escaped quote is part of a name, not a string
      i++;
    } else if (char === '/' && source.charAt(i + 1) === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 1;
    } else if (char === '"' || char === '\'') {
      let end = i + 1;
      while (end < source.length && source.charAt(end) !== char && source.charAt(end) !== '\n') {
        end += source.charAt(end) === '\\' ? 2 : 1;
      }
      literals.push(source.slice(i + 1, end));
      i = end;
    } else if ((char === 'u' || char === 'U') && !/[\w-]/.test(source.charAt(i - 1))) {
      reUrlOpen.lastIndex = i;
      if (reUrlOpen.test(source)) {
        const start = reUrlOpen.lastIndex;
        // A quoted URL is a string, read as one on the next turn
        if (source.charAt(start) !== '"' && source.charAt(start) !== '\'') {
          const close = source.indexOf(')', start);
          const end = close === -1 ? source.length : close;
          literals.push(source.slice(start, end));
          i = end;
        } else {
          i = start - 1;
        }
      }
    }
  }
  return literals;
}

function isLineTerminator(code, i) {
  const char = code.charCodeAt(i);
  return char === 10 || char === 13 || char === 0x2028 || char === 0x2029;
}

/**
 * What strings, template literals (between their substitutions), and regular expressions in
 * JavaScript hold, as written
 * @param {string} code
 * @returns {string[]}
 */
function findLiteralsJS(code) {
  const literals = [];
  // Whether each open brace is that of a template literal substitution
  const braces = [];
  let regexAllowed = true;
  for (let i = 0; i < code.length; i++) {
    const char = code.charAt(i);
    if (char === '\'' || char === '"') {
      let end = i + 1;
      while (end < code.length && code.charAt(end) !== char && code.charAt(end) !== '\n' && code.charAt(end) !== '\r') {
        end += code.charAt(end) === '\\' ? 2 : 1;
      }
      literals.push(code.slice(i + 1, end));
      i = end;
      regexAllowed = false;
    } else if (char === '`' || (char === '}' && braces[braces.length - 1] === true)) {
      if (char === '}') {
        braces.pop();
      }
      let end = i + 1;
      while (end < code.length && code.charAt(end) !== '`' && !(code.charAt(end) === '$' && code.charAt(end + 1) === '{')) {
        end += code.charAt(end) === '\\' ? 2 : 1;
      }
      literals.push(code.slice(i + 1, end));
      if (code.charAt(end) === '$') {
        braces.push(true);
        i = end + 1;
        regexAllowed = true;
      } else {
        i = end;
        regexAllowed = false;
      }
    } else if (char === '/' && code.charAt(i + 1) === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 1;
    } else if ((char === '/' && code.charAt(i + 1) === '/') || code.startsWith('<!--', i)) {
      while (i < code.length && !isLineTerminator(code, i)) {
        i++;
      }
      regexAllowed = true;
    } else if (char === '/' && regexAllowed) {
      let end = i + 1;
      let inClass = false;
      for (; end < code.length; end++) {
        const current = code.charAt(end);
        if (current === '\\') {
          end++;
        } else if (current === '[') {
          inClass = true;
        } else if (current === ']') {
          inClass = false;
        } else if ((current === '/' && !inClass) || current === '\n' || current === '\r') {
          break;
        }
      }
      literals.push(code.slice(i, end + 1));
      i = end;
      regexAllowed = false;
    } else if (isWordChar(char)) {
      let end = i + 1;
      while (end < code.length && isWordChar(code.charAt(end))) {
        end++;
      }
      regexAllowed = regexAfterWords.has(code.slice(i, end));
      i = end - 1;
    } else if (char === '{') {
      braces.push(false);
      regexAllowed = true;
    } else if (char === '}') {
      braces.pop();
      regexAllowed = true;
    } else if (char === ')' || char === ']') {
      regexAllowed = false;
    } else if (!/\s/.test(char)) {
      regexAllowed = true;
    }
  }
  return literals;
}

function isThenable(value) {
  return value !== null && typeof value === 'object' && typeof value.then === 'function';
}

/**
 * Have a code minifier return its input where the output would hold template code in strings,
 * regular expressions, and the like that the input does not; anywhere else, code may well hold the
 * same characters (`[[1,2]]`, `class{#a}`), but nothing escaped
 * @param {Function} minify - `minifyCSS` or `minifyJS`
 * @param {boolean} isJS
 * @param {object} options
 */
function guardCodeMinifier(minify, isJS, options) {
  const delimiters = options.delimiters;
  const decode = isJS ? decodeEscapesJS : decodeEscapesCSS;
  const read = isJS ? findLiteralsJS : findLiteralsCSS;
  const find = function (literals, decoder) {
    return findTemplateCode(literals, delimiters, decoder);
  };
  const findCode = function (literals) {
    return find(literals, decode);
  };
  const check = function (source, output) {
    if (typeof output !== 'string' || typeof source !== 'string' || output === source ||
      (!delimiters.opener.test(output) && !delimiters.patterns)) {
      return output;
    }
    const literals = read(output);
    if (isJS && !findCode(literals).size) {
      return output;
    }
    const literalsSource = read(source);
    if (!holdsMore(findCode(literalsSource), findCode(literals)) && !revealsEscaped(literalsSource, literals, decode, find) &&
      !(isJS ? revealsEscaped(literalsSource, literals, decode, find, true) : formsDelimitersInNames(source, output, delimiters))) {
      return output;
    }
    options.log('Keeping CSS or JavaScript as written, as minifying would turn escaped text into template code');
    return source;
  };
  return function (source) {
    const result = minify.apply(this, arguments);
    return isThenable(result)
      ? Promise.resolve(result).then(function (output) { return check(source, output); })
      : check(source, result);
  };
}

/**
 * Whether an escaped ampersand runs into a placeholder, for which a template may render the
 * rest of a character reference (e.g., `&amp;<?= $a ?>`), so that it has to stay escaped
 * @param {string} value - Attribute value, as written
 * @param {{markers: string[], toSource: function(string): string}} placeholders - What custom
 *   fragment and `htmlmin:ignore` placeholders hold, and what puts back what they stand for (as
 *   written, so `htmlmin:ignore` blocks with their comments)
 */
function holdsOpenReference(value, placeholders) {
  if (value.indexOf('&') === -1) {
    return false;
  }
  return placeholders.markers.some(function (marker) {
    if (value.indexOf(marker) === -1) {
      return false;
    }
    const pattern = new RegExp('&(?:amp|#0*38|#x0*26);?#?[0-9a-z]*((?:\\t|<!--)' + marker + '[0-9]+(?:' + marker + '|-->))', 'gi');
    // Placeholders include the whitespace around what they stand for
    return Array.from(value.matchAll(pattern)).some(function (match) {
      // What an `htmlmin:ignore` block holds follows its comment
      const source = placeholders.toSource(match[1]);
      return !/^\s/.test(source.startsWith(ignoreMarker) ? source.slice(ignoreMarker.length) : source);
    });
  });
}

// The `<` of an end tag of a `noscript`, `noframes`, or `noembed` element, whose content
// browsers read as raw text that ends at that tag, even within an attribute value or a script
const reFallbackEnd = /<(?=\/(noscript|noframes|noembed)[\s/>])/gi;

/**
 * Escape the end tags of `noscript`, `noframes`, and `noembed` elements that decoding references
 * or CSS and JavaScript escapes wrote into a value, as they would end such an element around it
 * (where the source has one, browsers end the element there already, so that is left as written)
 * @param {string} value - Attribute value, minified
 * @param {string} source - Attribute value, as written
 */
function escapeFallbackEnds(value, source) {
  if (typeof value !== 'string' || value.indexOf('</') === -1) {
    return value;
  }
  return value.replace(reFallbackEnd, function (lt, tag) {
    return new RegExp('</' + tag + '[\\s/>]', 'i').test(source) ? lt : '&lt;';
  });
}

// Text whose first `<` that browsers read as the start of a tag or the like leaves no attribute
// value or comment open, which would take in more than what is up to the next `>`
const reTagOpen = /^(?:[^<]|<(?![a-z!/?]))*<(?=[a-z!/?])(?!!--)(?:[^=]|=\s*(?:"[^"]*"|'[^']*')|=(?!\s*["']))*$/i;
// Text that would become markup right after a `<`
const reJoinsLt = /^[a-z!/?]/i;

/**
 * @param {string} text
 * @param {number} pos
 * @returns {boolean} Whether a `<` or an unfinished tag name stands right before `pos`
 */
function splitsTag(text, pos) {
  let start = pos;
  while (start > 0 && !/[\s>]/.test(text.charAt(start - 1))) {
    start--;
  }
  return /<(?:[a-z/!?]|$)/i.test(text.slice(start, pos));
}

// Whether `minifyCSS` or `minifyJS` changes code, which the defaults (also when wrapped for
// custom fragments) do not
function minifies(fn) {
  return fn !== identity && fn !== identityAsync && fn.minifies !== false;
}

const ignoreMarker = '<!-- htmlmin:ignore -->';
// Words after which a `/` starts a regular expression, not a division
const regexAfterWords = new Set(['await', 'case', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of', 'return', 'throw', 'typeof', 'void', 'yield']);

function isWordChar(char) {
  return /[\w$]/.test(char) || char.charCodeAt(0) > 127;
}

/**
 * The context of JavaScript or CSS code at each of `positions` (sorted): '' for code, the quote
 * of a string, '//' or '/*' for a comment, '/' for a regular expression, or 'url(' for an
 * unquoted URL in CSS
 * @param {string} code
 * @param {number[]} positions
 * @param {boolean} isCSS
 */
function lexContexts(code, positions, isCSS) {
  const contexts = [];
  const braces = [];
  let next = 0;
  let state = '';
  let regexAllowed = true;
  let inClass = false;
  for (let i = 0; i < code.length && next < positions.length; i++) {
    while (next < positions.length && positions[next] <= i) {
      contexts.push(state);
      next++;
    }
    const char = code.charAt(i);
    if (state === '\'' || state === '"') {
      if (char === '\\') {
        i++;
      } else if (char === state || char === '\n' || char === '\r') {
        state = '';
        regexAllowed = false;
      }
    } else if (state === '`') {
      if (char === '\\') {
        i++;
      } else if (char === '`') {
        state = '';
        regexAllowed = false;
      } else if (char === '$' && code.charAt(i + 1) === '{') {
        braces.push(true);
        state = '';
        regexAllowed = true;
        i++;
      }
    } else if (state === '//') {
      if (char === '\n' || char === '\r' || code.charCodeAt(i) === 0x2028 || code.charCodeAt(i) === 0x2029) {
        state = '';
        regexAllowed = true;
      }
    } else if (state === '/*') {
      if (char === '*' && code.charAt(i + 1) === '/') {
        state = '';
        i++;
      }
    } else if (state === '/') {
      if (char === '\\') {
        i++;
      } else if (char === '[') {
        inClass = true;
      } else if (char === ']') {
        inClass = false;
      } else if ((char === '/' && !inClass) || char === '\n' || char === '\r') {
        state = '';
        regexAllowed = false;
      }
    } else if (state === 'url(') {
      if (char === '\\') {
        i++;
      } else if (char === ')') {
        state = '';
      }
    } else if (char === '\'' || char === '"' || (char === '`' && !isCSS)) {
      state = char;
    } else if (char === '/' && code.charAt(i + 1) === '*') {
      state = '/*';
      i++;
    } else if (isCSS) {
      if ((char === 'u' || char === 'U') && code.slice(i, i + 4).toLowerCase() === 'url(') {
        let j = i + 4;
        while (j < code.length && /\s/.test(code.charAt(j))) {
          j++;
        }
        if (code.charAt(j) !== '\'' && code.charAt(j) !== '"') {
          state = 'url(';
        }
        i = j - 1;
      }
    } else if (char === '/' && code.charAt(i + 1) === '/') {
      state = '//';
      i++;
    } else if (char === '<' && code.startsWith('<!--', i)) {
      // A comment up to the end of the line, too
      state = '//';
      i += 3;
    } else if (char === '/') {
      if (regexAllowed) {
        state = '/';
        inClass = false;
      } else {
        regexAllowed = true;
      }
    } else if (isWordChar(char)) {
      let j = i + 1;
      while (j < code.length && isWordChar(code.charAt(j))) {
        j++;
      }
      regexAllowed = regexAfterWords.has(code.slice(i, j));
      i = j - 1;
    } else if (char === '}') {
      // The end of a template literal substitution
      if (braces.pop()) {
        state = '`';
      }
      regexAllowed = true;
    } else if (char === '{') {
      braces.push(false);
      regexAllowed = true;
    } else if (char === ')' || char === ']') {
      regexAllowed = false;
    } else if (!/\s/.test(char)) {
      regexAllowed = true;
    }
  }
  while (next < positions.length) {
    contexts.push(state);
    next++;
  }
  return contexts;
}

/**
 * The placeholders in code (by marker and number), with the context each is in, and the
 * placeholder as it stands there
 * @param {string} code
 * @param {string[]} markers
 * @param {boolean} isCSS
 * @returns {Array<[string, string, string]>}
 */
function placeholderContexts(code, markers, isCSS) {
  const found = [];
  markers.forEach(function (marker) {
    const pattern = new RegExp('(?:<!--)?(' + marker + '[0-9]+)(?:' + marker + '|-->)?', 'g');
    let match;
    while ((match = pattern.exec(code))) {
      found.push({ index: match.index, key: match[1], placeholder: match[0] });
    }
  });
  found.sort(function (a, b) {
    return a.index - b.index;
  });
  const contexts = found.length ? lexContexts(code, found.map(function (placeholder) { return placeholder.index; }), isCSS) : [];
  return found.map(function (placeholder, i) {
    return [placeholder.key, contexts[i], placeholder.placeholder];
  });
}

/**
 * Custom fragment placeholders as minifiers get them, with the whitespace around what they stand
 * for (which may end a line comment, say)
 * @param {string} code
 * @param {{markers: string[], toSource: function(string): string}} placeholders
 */
function expandPlaceholders(code, placeholders) {
  const pattern = new RegExp('\\t?(' + placeholders.markers.join('|') + ')[0-9]+\\1\\t?', 'g');
  return code.replace(pattern, function (match) {
    const source = placeholders.toSource(match);
    return source.slice(0, source.length - source.trimStart().length) + match.replace(/^\t|\t$/g, '') +
      source.slice(source.trimEnd().length);
  });
}

/**
 * Minify JavaScript or CSS, unless that moves a custom fragment or `htmlmin:ignore` placeholder
 * into another string, comment, or the like, or out of one: what it stands for is not escaped for
 * that, so that it would read differently there; such code is kept as written
 * @param {Function} minifier - `minifyJS` or `minifyCSS`
 * @param {string} code
 * @param {*} type - What the minifier gets after the code
 * @param {{markers: string[], toSource: function(string): string}} placeholders
 * @param {boolean} [isCSS]
 */
async function minifyCode(minifier, code, type, placeholders, isCSS) {
  const result = await minifier(code, type);
  if (typeof result !== 'string' || result === code || !placeholders.markers.length) {
    return result;
  }
  const before = new Map(placeholderContexts(expandPlaceholders(code, placeholders), placeholders.markers, isCSS));
  if (!before.size) {
    return result;
  }
  // Placeholders the minifier drops (as in comments) are no matter, nor `htmlmin:ignore` blocks it
  // moves into a string with other quotes (as when normalizing them) that they do not hold (unlike
  // template code, which may output any quotes)
  const moved = placeholderContexts(result, placeholders.markers, isCSS).some(function (placeholder) {
    const context = before.get(placeholder[0]);
    if (context === placeholder[1]) {
      return false;
    }
    return !/^['"]$/.test(context) || !/^['"]$/.test(placeholder[1]) || !placeholder[2].startsWith('<!--') ||
      placeholders.toSource(placeholder[2]).indexOf(placeholder[1]) !== -1;
  });
  return moved ? code : result;
}

async function minifyStyle(attrValue, options, placeholders) {
  // As with event handlers, minify what browsers read
  const code = options.decodeEntities || attrValue.indexOf('&') === -1 ? attrValue : decodeHTMLAttribute(attrValue);
  const result = await minifyCode(options.minifyCSS, code, 'inline', placeholders, true);
  // Left alone (e.g., as CSS that fails to minify), the value stays as written
  if (result === code) {
    return attrValue;
  }
  // With `decodeEntities`, `normalizeAttr` escapes the value (and keeps decoded template
  // delimiters from becoming template code either way)
  if (!result || options.decodeEntities) {
    return result;
  }
  return escapeReferences(result);
}

async function cleanAttributeValue(tag, attrName, attrValue, options, attrs, placeholders) {
  if (isEventAttribute(attrName, options)) {
    attrValue = trimWhitespace(attrValue).replace(/^javascript:\s*/i, '');
    if (!minifies(options.minifyJS)) {
      return options.minifyJS(attrValue, true);
    }
    // Browsers decode attribute values before running event-handler JS—
    // decode first so the minifier gets valid JavaScript
    const code = options.decodeEntities || attrValue.indexOf('&') === -1 ? attrValue : decodeHTMLAttribute(attrValue);
    const result = await minifyCode(options.minifyJS, code, true, placeholders);
    // With `decodeEntities`, `normalizeAttr` escapes the value
    return options.decodeEntities ? result : escapeReferences(result);
  } else if (attrName === 'class') {
    attrValue = trimWhitespace(attrValue);
    if (options.sortClassName) {
      attrValue = options.sortClassName(attrValue);
    } else {
      attrValue = collapseWhitespaceAll(attrValue);
    }
    return attrValue;
  } else if (isUriTypeAttribute(attrName, tag)) {
    attrValue = trimWhitespace(attrValue);
    return isLinkType(tag, attrs, 'canonical') ? attrValue : options.minifyURLs(attrValue);
  } else if (isNumberTypeAttribute(attrName, tag)) {
    return trimWhitespace(attrValue);
  } else if (attrName === 'style') {
    attrValue = trimWhitespace(attrValue);
    if (attrValue) {
      if (/;$/.test(attrValue) && !/&#?[0-9a-zA-Z]+;$/.test(attrValue)) {
        attrValue = attrValue.slice(0, -1).trimEnd() + ';';
      }
      attrValue = minifies(options.minifyCSS)
        ? await minifyStyle(attrValue, options, placeholders)
        : await options.minifyCSS(attrValue, 'inline');
    }
    return attrValue;
  } else if (isSrcset(attrName, tag)) {
    // https://html.spec.whatwg.org/multipage/embedded-content.html#attr-img-srcset
    attrValue = splitSrcset(trimWhitespace(attrValue), false).map(function (candidate) {
      const [url, , descriptorValue] = splitSrcsetDescriptor(candidate);
      let descriptor = '';
      if (descriptorValue) {
        const num = +descriptorValue.slice(0, -1);
        const suffix = descriptorValue.slice(-1);
        if (num !== 1 || suffix !== 'x') {
          descriptor = ' ' + num + suffix;
        }
      }
      const minified = options.minifyURLs(url);
      // Browsers skip commas at the start of a candidate, so the rest would become the URL
      const startsWithComma = typeof minified === 'string' && decodeHTMLAttribute(minified).startsWith(',');
      return (startsWithComma ? url : minified) + descriptor;
    }).join(', ');
  } else if (isMetaViewport(tag, attrs) && attrName === 'content') {
    // Integers are matched, too, so that a long run of digits is not rescanned for a `.`
    const collapsed = attrValue.replace(/\s+/g, '').replace(/[0-9]+(?:\.[0-9]+)?/g, function (numString) {
      // "0.90000" -> "0.9"
      // "1.0" -> "1"
      // "1.0001" -> "1.0001" (unchanged)
      return numString.includes('.') ? (+numString).toString() : numString;
    });
    // Removing whitespace may join template delimiters (`{ {`)
    attrValue = formsDelimiters(attrValue, collapsed, options.delimiters) ? attrValue : collapsed;
  } else if (isContentSecurityPolicy(tag, attrs) && attrName.toLowerCase() === 'content') {
    return collapseWhitespaceAll(attrValue);
  } else if (options.customAttrCollapse && options.customAttrCollapse.test(attrName)) {
    const collapsed = trimWhitespace(attrValue.replace(/ ?[\n\r]+ ?/g, '').replace(/\s{2,}/g, options.conservativeCollapse ? ' ' : ''));
    attrValue = formsDelimiters(attrValue, collapsed, options.delimiters) ? attrValue : collapsed;
  } else if (tag === 'script' && attrName === 'type') {
    if (attrValue.indexOf(';') !== -1) {
      const parts = attrValue.split(';');
      parts[0] = parts[0].trimEnd();
      for (let i = 1; i < parts.length - 1; i++) {
        parts[i] = parts[i].trim();
      }
      parts[parts.length - 1] = parts[parts.length - 1].trimStart();
      attrValue = parts.join(';');
    }
    attrValue = trimWhitespace(attrValue);
  } else if (isMediaQuery(tag, attrs, attrName)) {
    attrValue = trimWhitespace(attrValue);
    return minifyCode(options.minifyCSS, attrValue, 'media', placeholders, true);
  }
  return attrValue;
}

function isMetaViewport(tag, attrs) {
  if (tag !== 'meta') {
    return false;
  }
  for (let i = 0, len = attrs.length; i < len; i++) {
    if (attrs[i].name === 'name' && attrs[i].value === 'viewport') {
      return true;
    }
  }
}

function isContentSecurityPolicy(tag, attrs) {
  if (tag !== 'meta') {
    return false;
  }
  for (let i = 0, len = attrs.length; i < len; i++) {
    if (attrs[i].name.toLowerCase() === 'http-equiv' && attrs[i].value.toLowerCase() === 'content-security-policy') {
      return true;
    }
  }
}

function ignoreCSS(id) {
  return '/* clean-css ignore:start */' + id + '/* clean-css ignore:end */';
}

// Wrap CSS declarations for CleanCSS > 3.x
// See https://github.com/jakubpawlowicz/clean-css/issues/418
function wrapCSS(text, type) {
  switch (type) {
    case 'inline':
      return '*{' + text + '}';
    case 'media':
      return '@media ' + text + '{a{top:0}}';
    default:
      return text;
  }
}

function unwrapCSS(text, type) {
  switch (type) {
    case 'inline':
      return text.startsWith('*{') && text.endsWith('}') ? text.slice(2, -1) : text;
    case 'media':
      if (text.startsWith('@media ') && text.endsWith('}')) {
        const braceIndex = text.indexOf('{', 7);
        if (braceIndex !== -1) {
          return text.slice(7, braceIndex).trimEnd();
        }
      }
      return text;
  }
  return text;
}

async function cleanConditionalComment(comment, options, placeholders) {
  return options.processConditionalComments
    ? await replaceAsync(comment, /^(\[if\s[^\]]+]>)([\s\S]*?)(<!\[endif])$/, async function (match, prefix, text, suffix) {
      return prefix + await minifyHTML(text, options, true, placeholders) + suffix;
    })
    : comment;
}

// A tag name ends at whitespace, a slash, or the closing bracket, so `</scriptx>` names a
// different element and leaves the element running, as it does for browsers
const reScriptEnd = /<\/script(?=[\s/>])/i;
const reStyleEnd = /<\/style(?=[\s/>])/i;

// Whether content would end the `script` or `style` element holding it, or,
// by way of `<script` after an open `<!--`, keep a `script` element from ending at its end tag
// https://html.spec.whatwg.org/multipage/scripting.html#restrictions-for-contents-of-script-elements
function breaksRawText(content, tag) {
  if (tag !== 'script') {
    return content.search(reStyleEnd) !== -1;
  }
  if (content.search(reScriptEnd) !== -1) {
    return true;
  }
  let start = 0;
  while ((start = content.indexOf('<!--', start)) !== -1) {
    // The dashes of `<!--` may be those of `-->`, too (`<!-->`)
    const end = content.indexOf('-->', start + 2);
    if (/<script[\s/>]/i.test(content.slice(start, end === -1 ? undefined : end))) {
      return true;
    }
    if (end === -1) {
      return false;
    }
    start = end + 3;
  }
  return false;
}

async function processScript(text, options, tag, currentAttrs, placeholders) {
  for (let i = 0, len = currentAttrs.length; i < len; i++) {
    if (currentAttrs[i].name.toLowerCase() === 'type' &&
      options.processScripts.indexOf(currentAttrs[i].value) > -1) {
      // Minifying may decode what the template escapes for the element around it; what
      // placeholders stand for is put back, as the markup is read with it (minifying it then
      // goes by placeholders of its own, which change the options)
      const minified = await minifyHTML(placeholders.toSource(text), Object.create(options));
      return breaksRawText(minified, tag) ? text : minified;
    }
  }
  return text;
}

// Tag omission rules from https://html.spec.whatwg.org/multipage/syntax.html#optional-tags
// with the following deviations:
// - retain <body> if followed by <noscript>
// - </rb>, </rt>, </rtc>, </rp> & </tfoot> follow https://www.w3.org/TR/html5/syntax.html#optional-tags
// - retain all tags which are adjacent to non-standard HTML tags
const optionalStartTags = new Set(['html', 'head', 'body', 'colgroup', 'tbody']);
const optionalEndTags = new Set(['html', 'head', 'body', 'li', 'dt', 'dd', 'p', 'rb', 'rt', 'rtc', 'rp', 'optgroup', 'option', 'colgroup', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);
const headerTags = new Set(['meta', 'link', 'script', 'style', 'template', 'noscript']);
const descriptionTags = new Set(['dt', 'dd']);
const pBlockTags = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
const pInlineTags = new Set(['a', 'audio', 'del', 'ins', 'map', 'noscript', 'video']);
const rubyTags = new Set(['rb', 'rt', 'rtc', 'rp']);
const rtcTag = new Set(['rb', 'rtc', 'rp']);
const optionTag = new Set(['option', 'optgroup']);
const tableContentTags = new Set(['tbody', 'tfoot']);
const tableSectionTags = new Set(['thead', 'tbody', 'tfoot']);
const cellTags = new Set(['td', 'th']);
const topLevelTags = new Set(['html', 'head', 'body']);
const compactTags = new Set(['html', 'body']);
const looseTags = new Set(['head', 'colgroup', 'caption']);
const trailingTags = new Set(['dt', 'thead']);
const htmlTags = new Set(['a', 'abbr', 'acronym', 'address', 'applet', 'area', 'article', 'aside', 'audio', 'b', 'base', 'basefont', 'bdi', 'bdo', 'bgsound', 'big', 'blink', 'blockquote', 'body', 'br', 'button', 'canvas', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'command', 'content', 'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'dir', 'div', 'dl', 'dt', 'element', 'em', 'embed', 'fieldset', 'figcaption', 'figure', 'font', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html', 'i', 'iframe', 'image', 'img', 'input', 'ins', 'isindex', 'kbd', 'keygen', 'label', 'legend', 'li', 'link', 'listing', 'main', 'map', 'mark', 'marquee', 'menu', 'menuitem', 'meta', 'meter', 'multicol', 'nav', 'nobr', 'noembed', 'noframes', 'noscript', 'object', 'ol', 'optgroup', 'option', 'output', 'p', 'param', 'picture', 'plaintext', 'pre', 'progress', 'q', 'rb', 'rp', 'rt', 'rtc', 'ruby', 's', 'samp', 'script', 'section', 'select', 'shadow', 'small', 'source', 'spacer', 'span', 'strike', 'strong', 'style', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track', 'tt', 'u', 'ul', 'var', 'video', 'wbr', 'xmp']);

function canRemoveParentTag(optionalStartTag, tag) {
  switch (optionalStartTag) {
    case 'html':
    case 'head':
      return true;
    case 'body':
      return !headerTags.has(tag);
    case 'colgroup':
      return tag === 'col';
    case 'tbody':
      return tag === 'tr';
  }
  return false;
}

function isStartTagMandatory(optionalEndTag, tag) {
  switch (tag) {
    case 'colgroup':
      return optionalEndTag === 'colgroup';
    case 'tbody':
      return tableSectionTags.has(optionalEndTag);
  }
  return false;
}

function canRemovePrecedingTag(optionalEndTag, tag) {
  switch (optionalEndTag) {
    case 'html':
    case 'head':
    case 'body':
    case 'colgroup':
    case 'caption':
      return true;
    case 'li':
    case 'optgroup':
    case 'tr':
      return tag === optionalEndTag;
    case 'dt':
    case 'dd':
      return descriptionTags.has(tag);
    case 'p':
      return pBlockTags.has(tag);
    case 'rb':
    case 'rt':
    case 'rp':
      return rubyTags.has(tag);
    case 'rtc':
      return rtcTag.has(tag);
    case 'option':
      return optionTag.has(tag);
    case 'thead':
    case 'tbody':
      return tableContentTags.has(tag);
    case 'tfoot':
      return tag === 'tbody';
    case 'td':
    case 'th':
      return cellTags.has(tag);
  }
  return false;
}

const reEmptyAttribute = new RegExp(
  '^(?:class|id|style|title|lang|dir|on(?:focus|blur|change|click|dblclick|mouse(' +
  '?:down|up|over|move|out)|key(?:press|down|up)))$');

function canDeleteEmptyAttribute(tag, attrName, attrValue, options) {
  const isValueEmpty = !attrValue || /^\s*$/.test(attrValue);
  if (!isValueEmpty) {
    return false;
  }
  if (typeof options.removeEmptyAttributes === 'function') {
    return options.removeEmptyAttributes(attrName, tag);
  }
  return (tag === 'input' && attrName === 'value') || reEmptyAttribute.test(attrName);
}

function hasAttrName(name, attrs) {
  for (let i = attrs.length - 1; i >= 0; i--) {
    if (attrs[i].name === name) {
      return true;
    }
  }
  return false;
}

function canRemoveElement(tag, attrs) {
  switch (tag) {
    case 'textarea':
      return false;
    case 'audio':
    case 'script':
    case 'video':
      if (hasAttrName('src', attrs)) {
        return false;
      }
      break;
    case 'iframe':
      if (hasAttrName('src', attrs) || hasAttrName('srcdoc', attrs)) {
        return false;
      }
      break;
    case 'object':
      if (hasAttrName('data', attrs)) {
        return false;
      }
      break;
    case 'applet':
      if (hasAttrName('code', attrs)) {
        return false;
      }
      break;
  }
  return true;
}

function canCollapseWhitespace(tag) {
  return !/^(?:script|style|pre|textarea)$/.test(tag);
}

function canTrimWhitespace(tag) {
  return !/^(?:pre|textarea)$/.test(tag);
}

async function normalizeAttr(attr, attrs, tag, options, placeholders) {
  const attrName = options.name(attr.name);
  let attrValue = attr.value;

  // Whether the value is minified as browsers read it, with its character references decoded
  const minifiesDecoded = isEventAttribute(attrName, options)
    ? minifies(options.minifyJS)
    : attrName === 'style' && minifies(options.minifyCSS);

  // Decoding an escaped ampersand that runs into a placeholder would let what it stands for
  // complete a character reference—leave such values as written
  if (attrValue && placeholders.markers.length) {
    if ((minifiesDecoded || options.decodeEntities) && holdsOpenReference(attrValue, placeholders)) {
      if (minifiesDecoded) {
        return {
          attr,
          name: attrName,
          value: attrValue
        };
      }
      options = Object.create(options);
      options.decodeEntities = false;
    }
  }

  if (options.decodeEntities && attrValue) {
    attrValue = decodeHTMLAttribute(attrValue);
  }

  if ((options.removeRedundantAttributes &&
    isAttributeRedundant(tag, attrName, attrValue, attrs)) ||
    (options.removeScriptTypeAttributes && tag === 'script' &&
      attrName === 'type' && isScriptTypeAttribute(attrValue) && !keepScriptTypeAttribute(attrValue)) ||
    (options.removeStyleLinkTypeAttributes && (tag === 'style' || tag === 'link') &&
      attrName === 'type' && isStyleLinkTypeAttribute(attrValue))) {
    return;
  }

  if (attrValue) {
    attrValue = await cleanAttributeValue(tag, attrName, attrValue, options, attrs, placeholders);
  }

  if (options.removeEmptyAttributes &&
    canDeleteEmptyAttribute(tag, attrName, attrValue, options)) {
    return;
  }

  if (options.decodeEntities && attrValue) {
    attrValue = escapeReferences(attrValue);
  }

  // Decoded references must not write template delimiters (`&lt;%` becoming `<%`): where they
  // would, they stay escaped, or the value stays as written
  if (attrValue && attr.value.indexOf('&') !== -1 && (options.decodeEntities || minifiesDecoded) &&
    formsDelimiters(attr.value, decodeHTMLAttribute(attr.value), options.delimiters)) {
    const escaped = escapeDelimiters(attr.value, attrValue, options.delimiters, decodeHTMLAttribute);
    if (escaped !== null) {
      attrValue = escaped;
    } else {
      // Code is kept as written, as it is minified as browsers read it
      attrValue = minifiesDecoded ? attr.value : decodeAroundDelimiters(attr.value, options.delimiters);
    }
  }

  if (attrValue) {
    attrValue = escapeFallbackEnds(attrValue, attr.value);
  }

  return {
    attr,
    name: attrName,
    value: attrValue
  };
}

function buildAttr(normalized, hasUnarySlash, options, isLast, placeholders) {
  const attrName = normalized.name;
  let attrValue = normalized.value;
  const attr = normalized.attr;
  let attrQuote = attr.quote;
  let attrFragment;
  let emittedAttrValue;

  if (typeof attrValue !== 'undefined' && (!options.removeAttributeQuotes ||
    placeholders.markers.some(function (marker) { return attrValue.indexOf(marker) !== -1; }) ||
    !canRemoveAttributeQuotes(attrValue))) {
    if (!options.preventAttributesEscaping) {
      if (typeof options.quoteCharacter === 'undefined') {
        const apos = (attrValue.match(/'/g) || []).length;
        const quot = (attrValue.match(/"/g) || []).length;
        attrQuote = apos < quot ? '\'' : '"';
      } else {
        attrQuote = options.quoteCharacter === '\'' ? '\'' : '"';
      }
      // What a placeholder stands for is not escaped, so that it cannot go into quotes it holds
      if (attr.quote && attrQuote !== attr.quote &&
        placeholders.toSource(attrValue).split(attrQuote).length > attrValue.split(attrQuote).length) {
        attrQuote = attr.quote;
      }
      if (attrQuote === '"') {
        attrValue = attrValue.replace(/"/g, '&#34;');
      } else {
        attrValue = attrValue.replace(/'/g, '&#39;');
      }
    }
    emittedAttrValue = attrQuote + attrValue + attrQuote;
    if (!isLast && !options.removeTagWhitespace) {
      emittedAttrValue += ' ';
    }
  } else if (isLast && !hasUnarySlash && !/\/$/.test(attrValue)) {
    // make sure trailing slash is not interpreted as HTML self-closing tag
    emittedAttrValue = attrValue;
  } else {
    emittedAttrValue = attrValue + ' ';
  }

  if (typeof attrValue === 'undefined' || (options.collapseBooleanAttributes &&
    isBooleanAttribute(attrName.toLowerCase(), attrValue.toLowerCase()))) {
    attrFragment = attrName;
    if (!isLast) {
      attrFragment += ' ';
    }
  } else {
    attrFragment = attrName + attr.customAssign + emittedAttrValue;
  }

  return attr.customOpen + attrFragment + attr.customClose;
}

function identity(value) {
  return value;
}

function identityAsync(value) {
  return Promise.resolve(value);
}

const processOptions = (inputOptions) => {
  const options = {
    name: function (name) {
      return name.toLowerCase();
    },
    canCollapseWhitespace,
    canTrimWhitespace,
    html5: true,
    ignoreCustomComments: [
      /^!/,
      /^\s*#/
    ],
    ignoreCustomFragments: [
      /<%[\s\S]*?%>/,
      /<\?[\s\S]*?\?>/
    ],
    includeAutoGeneratedTags: true,
    log: identity,
    minifyCSS: identityAsync,
    minifyJS: identity,
    minifyURLs: identity
  };

  Object.keys(inputOptions).forEach(function (key) {
    const option = inputOptions[key];

    if (key === 'caseSensitive') {
      if (option) {
        options.name = identity;
      }
    } else if (key === 'log') {
      if (typeof option === 'function') {
        options.log = option;
      }
    } else if (key === 'minifyCSS' && typeof option !== 'function') {
      if (!option) {
        return;
      }

      const cleanCssOptions = typeof option === 'object' ? option : {};

      options.minifyCSS = async function (text, type) {
        if (options.minifyURLs !== identity) {
          // Each kind of URL is matched on its own, without white space or a lazy match to
          // backtrack into, so that the pattern does not rescan long runs; an unquoted one ends
          // at an unescaped `(`, too, so that each of many `url(` is not read on to the end
          text = text.replace(
            /(url\s*\(\s*)(?!\s)(?:"([^"\r\n\u2028\u2029]*)"|'([^'\r\n\u2028\u2029]*)'|((?:[^\s()\\]|\\\S)+))(\s*\))/gi,
            function (match, prefix, doubleQuoted, singleQuoted, unquoted, suffix) {
              const quote = typeof doubleQuoted !== 'undefined' ? '"' : typeof singleQuoted !== 'undefined' ? '\'' : '';
              const url = quote === '"' ? doubleQuoted : quote ? singleQuoted : unquoted;
              // The built-in URL minifier (the one with `fragmentMarkers`) would read CSS escapes
              // as slashes
              if (options.minifyURLs.fragmentMarkers && url.indexOf('\\') !== -1) {
                return match;
              }
              return prefix + quote + options.minifyURLs(url) + quote + suffix;
            }
          );
        }

        const inputCSS = wrapCSS(text, type);

        return new Promise((resolve) => {
          new CleanCSS(cleanCssOptions).minify(inputCSS, (_err, output) => {
            if (output.errors.length > 0) {
              output.errors.forEach(options.log);
              resolve(text);
            }

            const outputCSS = unwrapCSS(output.styles, type);
            resolve(outputCSS);
          });
        });
      };
    } else if (key === 'minifyJS' && typeof option !== 'function') {
      if (!option) {
        return;
      }

      const terserOptions = typeof option === 'object' ? option : {};

      terserOptions.parse = {
        ...terserOptions.parse,
        bare_returns: false
      };

      options.minifyJS = async function (text, inline) {
        const start = text.match(/^\s*<!--.*/);
        let code = start ? text.slice(start[0].length) : text;
        if (start) {
          // What `/\n\s*-->\s*$/` removes, found without rescanning long runs of white space
          const trimmedEnd = code.trimEnd();
          if (trimmedEnd.endsWith('-->')) {
            const beforeClose = trimmedEnd.slice(0, -3);
            const wsStart = beforeClose.trimEnd().length;
            const nlIndex = beforeClose.indexOf('\n', wsStart);
            if (nlIndex !== -1) {
              code = beforeClose.slice(0, nlIndex);
            }
          }
        }

        terserOptions.parse.bare_returns = inline;

        try {
          const result = await terser(code, terserOptions);
          return result.code.replace(/;$/, '');
        } catch (error) {
          options.log(error);
          return text;
        }
      };
    } else if (key === 'minifyURLs' && typeof option !== 'function') {
      if (!option) {
        return;
      }

      let relateUrlOptions = option;

      if (typeof option === 'string') {
        relateUrlOptions = { site: option };
      } else if (typeof option !== 'object') {
        relateUrlOptions = {};
      }

      // Markers of the custom fragment placeholders in the markup being minified (see `minifyHTML`)
      const fragmentMarkers = [];

      options.minifyURLs = Object.assign(function (text) {
        try {
          const url = RelateURL.relate(text, relateUrlOptions);
          // A shortened URL can mean something else on its own, such as `javascript:…` or `//host`,
          // and the URL parser may drop line breaks and tabs, which may separate template delimiters
          return keepsOrigin(url, text, relateUrlOptions, fragmentMarkers) &&
            !formsTemplateCode(text, url, options.delimiters) ? url : text;
        } catch (err) {
          options.log(err);
          return text;
        }
      }, { fragmentMarkers });
    } else {
      options[key] = option;
    }
  });

  // Template delimiters that escaped text must not turn into, which minifying CSS and JavaScript
  // may write by decoding escapes or joining strings
  options.delimiters = createDelimiters(options.ignoreCustomFragments);
  if (minifies(options.minifyCSS)) {
    options.minifyCSS = guardCodeMinifier(options.minifyCSS, false, options);
  }
  if (minifies(options.minifyJS)) {
    options.minifyJS = guardCodeMinifier(options.minifyJS, true, options);
  }
  return options;
};

function uniqueId(value) {
  let id;
  do {
    id = Math.random().toString(36).replace(/^0\.[0-9]*/, '');
  } while (~value.indexOf(id));
  return id;
}

const specialContentTags = new Set(['script', 'style']);

async function createSortFns(value, options, uidIgnore, uidAttr) {
  const attrChains = options.sortAttributes && Object.create(null);
  const classChain = options.sortClassName && new TokenChain();

  function attrNames(attrs) {
    return attrs.map(function (attr) {
      return options.name(attr.name);
    });
  }

  function shouldSkipUID(token, uid) {
    return !uid || token.indexOf(uid) === -1;
  }

  function shouldSkipUIDs(token) {
    return shouldSkipUID(token, uidIgnore) && shouldSkipUID(token, uidAttr);
  }

  async function scan(input) {
    let currentTag, currentType;
    const parser = new HTMLParser(input, {
      start: function (tag, attrs) {
        if (attrChains) {
          if (!attrChains[tag]) {
            attrChains[tag] = new TokenChain();
          }
          attrChains[tag].add(attrNames(attrs).filter(shouldSkipUIDs));
        }
        for (let i = 0, len = attrs.length; i < len; i++) {
          const attr = attrs[i];
          if (classChain && attr.value && options.name(attr.name) === 'class') {
            classChain.add(trimWhitespace(attr.value).split(/[ \t\n\f\r]+/).filter(shouldSkipUIDs));
          } else if (options.processScripts && attr.name.toLowerCase() === 'type') {
            currentTag = tag;
            currentType = attr.value;
          }
        }
      },
      end: function () {
        currentTag = '';
      },
      chars: async function (text) {
        if (options.processScripts && specialContentTags.has(currentTag) &&
          options.processScripts.indexOf(currentType) > -1) {
          await scan(text);
        }
      }
    });

    await parser.parse();
  }

  const log = options.log;
  options.log = identity;
  options.sortAttributes = false;
  options.sortClassName = false;
  await scan(await minifyHTML(value, options));
  options.log = log;
  if (attrChains) {
    const attrSorters = Object.create(null);
    for (const tag in attrChains) {
      attrSorters[tag] = attrChains[tag].createSorter();
    }
    options.sortAttributes = function (tag, attrs) {
      const sorter = attrSorters[tag];
      if (sorter) {
        const attrMap = Object.create(null);
        const names = attrNames(attrs);
        names.forEach(function (name, index) {
          (attrMap[name] || (attrMap[name] = [])).push(attrs[index]);
        });
        sorter.sort(names).forEach(function (name, index) {
          attrs[index] = attrMap[name].shift();
        });
      }
    };
  }
  if (classChain) {
    const sorter = classChain.createSorter();
    options.sortClassName = function (value) {
      return sorter.sort(value.split(/[ \n\f\r]+/)).join(' ');
    };
  }
}

/**
 * Replace what a pattern matches together with the white space around it, which is taken in
 * without the pattern, as `\s*…\s*` rescans a long run of white space from each of its characters
 * @param {string} str
 * @param {{exec: function(string): (Array|null), lastIndex: number}} coreRegex - Global, matching
 *   what is replaced without the white space around it
 * @param {function(string, string, Array, string): string} replacer - Called with what is replaced,
 *   the white space before, the match, and the white space after
 */
function replaceWithSurroundingWhitespace(str, coreRegex, replacer) {
  coreRegex.lastIndex = 0;
  let result = '';
  let lastEnd = 0;
  let replaced = false;
  let match;

  while ((match = coreRegex.exec(str)) !== null) {
    let start = match.index;
    let end = start + match[0].length;

    while (start > lastEnd && /\s/.test(str[start - 1])) {
      start--;
    }
    while (end < str.length && /\s/.test(str[end])) {
      end++;
    }

    result += str.slice(lastEnd, start);
    result += replacer(
      str.slice(start, end),
      str.slice(start, match.index),
      match,
      str.slice(match.index + match[0].length, end)
    );
    lastEnd = end;
    replaced = true;

    if (end > coreRegex.lastIndex) {
      coreRegex.lastIndex = end;
    } else if (match[0].length === 0) {
      coreRegex.lastIndex++;
    }
  }

  return replaced ? result + str.slice(lastEnd) : str;
}

// A custom fragment written as `open[\s\S]*?close`, whose matches can be found without a regex
// (where `.` or a negated class stands for what is between, it can't hold all characters, and
// with `+?` or `{n,m}?` it has a length, which a regex then tells); like the pattern that joins
// them, it goes by the source alone
function toSpannedFragment(pattern) {
  const match = pattern && typeof pattern.source === 'string' ? reDelimitedPattern.exec(pattern.source) : null;
  if (!match || match[2] || match[3] !== undefined || match[4] !== '*') {
    return null;
  }
  const open = toLiteral(match[1]);
  const close = toLiteral(match[7]);
  return open && close ? { open, close } : null;
}

/**
 * What finds custom fragments, one right after another as `(?:a|b)+` does. Where all are written
 * as `open[\s\S]*?close`, it does without a regex, which would look through all the rest from
 * each opening delimiter that no closing one follows
 * @param {RegExp[]} patterns - `ignoreCustomFragments`
 * @param {string[]} sources - Their sources
 * @param {string} value - What is searched
 * @returns {{exec: function(string): (Array|null), lastIndex: number} | null} `null` where no
 *   fragment can match
 */
function createFragmentFinder(patterns, sources, value) {
  const fragments = patterns.map(toSpannedFragment);
  // A fragment with a delimiter the value doesn't hold matches nowhere
  const active = [];
  fragments.forEach(function (fragment, i) {
    if (!fragment || (value.indexOf(fragment.open) !== -1 && value.indexOf(fragment.close) !== -1)) {
      active.push(i);
    }
  });
  if (!active.length) {
    return null;
  }
  if (!fragments.every(Boolean)) {
    return new RegExp('(?:' + active.map(function (i) {
      return sources[i];
    }).join('|') + ')+', 'g');
  }
  const spans = active.map(function (i) {
    return fragments[i];
  });
  let text;
  // For each fragment, the last position it may start at, with a closing delimiter after it
  let lastStarts;
  return {
    lastIndex: 0,
    exec: function (str) {
      if (str !== text) {
        text = str;
        lastStarts = spans.map(function (span) {
          return str.lastIndexOf(span.close) - span.open.length;
        });
      }
      // Where the fragment that matches first at a position ends (the first closing delimiter
      // after its opening one, as `[\s\S]*?` matches as little as it can)
      const matchAt = function (pos) {
        for (let i = 0; i < spans.length; i++) {
          if (pos <= lastStarts[i] && str.startsWith(spans[i].open, pos)) {
            return str.indexOf(spans[i].close, pos + spans[i].open.length) + spans[i].close.length;
          }
        }
        return -1;
      };
      for (let start = this.lastIndex; start < str.length; start++) {
        let end = matchAt(start);
        if (end !== -1) {
          for (let next = matchAt(end); next !== -1; next = matchAt(end)) {
            end = next;
          }
          const match = [str.slice(start, end)];
          match.index = start;
          this.lastIndex = end;
          return match;
        }
      }
      this.lastIndex = 0;
      return null;
    }
  };
}

async function minifyHTML(value, options, partialMarkup, outerPlaceholders) {
  // Whitespace the input ends in, which goes unless that end is kept as written
  const inputEnd = value.slice(trimWhitespaceEnd(value).length);
  if (options.collapseWhitespace) {
    value = collapseWhitespace(value, options, true, true);
  }

  const buffer = [];
  let charsPrevTag;
  let currentChars = '';
  let hasChars;
  let currentTag = '';
  let currentAttrs = [];
  const stackNoTrimWhitespace = [];
  const stackNoCollapseWhitespace = [];
  let optionalStartTag = '';
  let optionalEndTag = '';
  const ignoredMarkupChunks = [];
  const ignoredCustomMarkupChunks = [];
  let uidIgnore;
  let uidAttr;
  // Replaces custom fragment placeholders with the white space around them
  let replaceUid;
  // For `trimTrailingWhitespace`, where a walk back from an entry in `buffer` ended before
  const trimPrev = [];
  // How many elements are open whose end tag, in a script, ends them (see `reFallbackEnd`), in
  // all and by name; searching a list of them on each end tag took quadratic time
  let fallbackDepth = 0;
  const fallbackCounts = new Map();
  // Whether the parser kept the rest as written, from where browsers end one of them early
  let restKept = false;
  // Under `continueOnParseError`, the first text entry that may hold a `<` kept as text without
  // a `>` after it, for `escapeOpenLt`, and whether markup right after it was checked
  let openLtIndex = -1;
  let openLtChecked = false;
  // Whether a node was removed since the last entry was added to `buffer`, which is the only
  // place where what follows may join such a `<`
  let removed = false;
  // Whether each entry in `buffer` is text, for text that comes to follow it to be kept from
  // forming template delimiters with it
  const bufferTexts = [];
  let uidIgnorePlaceholderPattern;

  // temporarily replace ignored chunks with comments,
  // so that we don't have to worry what's there.
  // for all we care there might be
  // completely-horribly-broken-alien-non-html-emoj-cthulhu-filled content
  const ignoreMarkerLength = '<!-- htmlmin:ignore -->'.length;
  value = value.replace(/<!-- htmlmin:ignore -->([\s\S]*?)<!-- htmlmin:ignore -->/g, function (match, group1, offset, string) {
    // Without comments that split a tag, what stands around them would become one, so such a
    // block is kept as written
    if (splitsTag(string, offset) || splitsTag(string, offset + match.length - ignoreMarkerLength) || reTagOpen.test(group1.slice(group1.lastIndexOf('>') + 1))) {
      return match;
    }
    if (!uidIgnore) {
      uidIgnore = uniqueId(value);
      const pattern = new RegExp('^' + uidIgnore + '([0-9]+)$');
      uidIgnorePlaceholderPattern = pattern;
      if (options.ignoreCustomComments) {
        options.ignoreCustomComments = options.ignoreCustomComments.slice();
      } else {
        options.ignoreCustomComments = [];
      }
      options.ignoreCustomComments.push(pattern);
    }
    const token = '<!--' + uidIgnore + ignoredMarkupChunks.length + '-->';
    ignoredMarkupChunks.push(group1);
    return token;
  });

  const customFragments = options.ignoreCustomFragments.map(function (re) {
    return re.source;
  });
  // Fragments are found on their own, and the white space around them is taken in without a
  // regex, as `\s*(?:…)+\s*` rescans a long run of white space from each of its characters
  const fragmentFinder = customFragments.length ? createFragmentFinder(options.ignoreCustomFragments, customFragments, value) : null;
  if (fragmentFinder) {
    // temporarily replace custom ignored fragments with unique attributes
    value = replaceWithSurroundingWhitespace(value, fragmentFinder, function (match) {
      if (!uidAttr) {
        uidAttr = uniqueId(value);
        replaceUid = function (str, replacer) {
          const uidTokenPattern = new RegExp(uidAttr + '([0-9]+)' + uidAttr, 'g');
          return replaceWithSurroundingWhitespace(str, uidTokenPattern, function (m, prefix, tokenMatch, suffix) {
            return replacer(m, prefix, tokenMatch[1], suffix);
          });
        };
        // Searches each warning from where the one before matched (as one pattern for both
        // used to), with the white space after a placeholder, but none before, to rescan
        const warningPattern = new RegExp(uidAttr + '([0-9]+)' + uidAttr + '\\s*', 'g');

        // What a placeholder stands for may change where a shortened URL leads
        if (options.minifyURLs.fragmentMarkers) {
          options.minifyURLs.fragmentMarkers.push(uidAttr);
        }

        if (options.minifyCSS) {
          options.minifyCSS = (function (fn) {
            return Object.assign(function (text, type) {
              text = replaceUid(text, function (match, prefix, index) {
                const chunks = ignoredCustomMarkupChunks[+index];
                return chunks[1] + uidAttr + index + uidAttr + chunks[2];
              });

              const ids = [];
              warningPattern.lastIndex = 0;
              new CleanCSS().minify(wrapCSS(text, type)).warnings.forEach(function (warning) {
                const match = warningPattern.exec(warning);
                if (match) {
                  const id = uidAttr + match[1] + uidAttr;
                  text = text.replace(id, ignoreCSS(id));
                  ids.push(id);
                }
              });

              return fn(text, type).then(chunk => {
                ids.forEach(function (id) {
                  chunk = chunk.replace(ignoreCSS(id), id);
                });

                return chunk;
              });
            }, { minifies: minifies(fn) });
          })(options.minifyCSS);
        }

        if (options.minifyJS) {
          options.minifyJS = (function (fn) {
            return Object.assign(function (text, type) {
              return fn(replaceUid(text, function (match, prefix, index) {
                const chunks = ignoredCustomMarkupChunks[+index];
                return chunks[1] + uidAttr + index + uidAttr + chunks[2];
              }), type);
            }, { minifies: minifies(fn) });
          })(options.minifyJS);
        }
      }

      const token = uidAttr + ignoredCustomMarkupChunks.length + uidAttr;
      // Split off the surrounding whitespace without a regex: `/^(\s*)[\s\S]*?(\s*)$/`
      // backtracks quadratically on a long whitespace run inside the fragment.
      const leading = match.length - match.trimStart().length;
      const trailing = leading === match.length ? 0 : match.length - match.trimEnd().length;
      ignoredCustomMarkupChunks.push([match, match.slice(0, leading), match.slice(match.length - trailing)]);
      return '\t' + token + '\t';
    });
  }

  // What custom fragment and `htmlmin:ignore` placeholders hold (also those of the markup this
  // is part of, e.g., for conditional comments), and what puts back what they stand for, as written
  // (`htmlmin:ignore` blocks with their comments)
  const reFragmentPlaceholder = uidAttr && new RegExp('\\t?' + uidAttr + '([0-9]+)' + uidAttr + '\\t?', 'g');
  const reIgnorePlaceholder = uidIgnore && new RegExp('<!--' + uidIgnore + '([0-9]+)-->', 'g');
  const placeholders = {
    markers: [uidIgnore, uidAttr].filter(Boolean).concat(outerPlaceholders ? outerPlaceholders.markers : []),
    toSource: function (text) {
      if (uidAttr && text.indexOf(uidAttr) !== -1) {
        text = text.replace(reFragmentPlaceholder, function (match, index) {
          const chunks = ignoredCustomMarkupChunks[+index];
          return chunks ? chunks[0] : match;
        });
      }
      if (uidIgnore && text.indexOf(uidIgnore) !== -1) {
        text = text.replace(reIgnorePlaceholder, function (match, index) {
          const content = ignoredMarkupChunks[+index];
          return content === undefined ? match : ignoreMarker + content + ignoreMarker;
        });
      }
      return outerPlaceholders ? outerPlaceholders.toSource(text) : text;
    }
  };

  // What the start of text cannot have escaped to keep it from forming template delimiters with
  // the text before it: character references, characters numeric references do not stand for
  // (`&#128;` is `€`), and custom fragment placeholders
  const reUnescapable = new RegExp('^(?:&#?\\w+;?|[\\x80-\\x9f]' + placeholders.markers.map(function (marker) {
    return '|\\s*' + marker + '[0-9]+' + marker + '\\t?';
  }).join('') + ')+');

  if ((options.sortAttributes && typeof options.sortAttributes !== 'function') ||
    (options.sortClassName && typeof options.sortClassName !== 'function')) {
    await createSortFns(value, options, uidIgnore, uidAttr);
  }

  function _canCollapseWhitespace(tag, attrs) {
    return options.canCollapseWhitespace(tag, attrs, canCollapseWhitespace);
  }

  function _canTrimWhitespace(tag, attrs) {
    return options.canTrimWhitespace(tag, attrs, canTrimWhitespace);
  }

  // Minifying decodes escapes, which may write the end tag of a `noscript` element around the
  // code, so that the code is kept as written there
  function endsFallback(code) {
    return fallbackDepth > 0 && typeof code === 'string' && code.search(reFallbackEnd) !== -1;
  }

  function truncateBuffer(length) {
    buffer.length = Math.max(0, length);
    bufferTexts.length = buffer.length;
    trimPrev.length = Math.min(trimPrev.length, buffer.length);
    if (buffer.length <= openLtIndex) {
      openLtIndex = -1;
    }
    removed = true;
  }

  function removeStartTag() {
    let index = buffer.length - 1;
    while (index > 0 && !/^<[^/!]/.test(buffer[index])) {
      index--;
    }
    truncateBuffer(index);
  }

  function removeEndTag() {
    let index = buffer.length - 1;
    while (index > 0 && !/^<\//.test(buffer[index])) {
      index--;
    }
    truncateBuffer(index);
  }

  // Where a node was removed after a `<` kept as text, `next` moves up to it and would make it a
  // tag (`<<!---->img>`), or become part of one, so such a `<` is written as a reference
  // (browsers read what was removed as the end of the tag, and `next` as text)
  function escapeOpenLt(next, isText) {
    if (openLtIndex === -1 || !next) {
      return;
    }
    // A tag or comment may be removed yet, so for text after it, the `<` still counts; for
    // another one right after it, there is nothing new to check (text that starts with a `<`
    // kept as text is no such markup, and settles it)
    const isMarkup = !isText && next.length > 1 && next.charAt(0) === '<';
    if (isMarkup && openLtChecked) {
      return;
    }
    let index = buffer.length - 1;
    let text = '';
    for (; index >= openLtIndex; index--) {
      const entry = buffer[index];
      const end = entry.lastIndexOf('>') + 1;
      text = entry.slice(end) + text;
      if (end) {
        break;
      }
    }
    // Collapsing whitespace may yet trim text of whitespace alone, along with whitespace at the
    // end of what stands before it, so that such text keeps no `<` from joining a letter
    const trimmable = isText && options.collapseWhitespace && !trimWhitespaceEnd(next);
    if (reTagOpen.test(trimmable ? trimWhitespaceEnd(text) + 'a' : text + next.charAt(0))) {
      for (let i = Math.max(index, openLtIndex); i < buffer.length; i++) {
        const entry = buffer[i];
        const end = entry.lastIndexOf('>') + 1;
        if (entry.indexOf('<', end) !== -1) {
          buffer[i] = entry.slice(0, end) + entry.slice(end).replace(/</g, '&lt;');
        }
      }
    } else if (isMarkup) {
      openLtChecked = true;
      return;
    }
    openLtIndex = -1;
  }

  // Adds a node to `buffer`, keeping a `<` kept as text before it from becoming a tag with it
  function bufferPush(entry, isText) {
    if (entry && options.continueOnParseError) {
      // Only where a node was removed may the entry move up to such a `<`, and checking just
      // there keeps the cost linear, also for long runs of text without a `>`
      if (removed) {
        escapeOpenLt(entry, isText);
      }
      if (isText) {
        openLtChecked = false;
        // `indexOf` settles most text, and is much faster than `lastIndexOf`
        if (openLtIndex === -1 && entry.indexOf('<') !== -1 && entry.lastIndexOf('<') > entry.lastIndexOf('>')) {
          openLtIndex = buffer.length;
        }
      }
    }
    bufferTexts[buffer.length] = Boolean(isText);
    buffer.push(entry);
    if (entry) {
      removed = false;
    }
  }

  // The end of the text written last, back to the markup before it, at most `length` characters
  function getTextBefore(length) {
    let text = '';
    for (let i = buffer.length - 1; i >= 0 && text.length < length; i--) {
      // Nodes that were removed leave empty entries
      if (!buffer[i]) {
        continue;
      }
      if (!bufferTexts[i]) {
        break;
      }
      text = buffer[i].slice(-length) + text;
    }
    return text.slice(-length);
  }

  // look for trailing whitespaces, bypass any inline tags
  // (where an earlier walk passed an entry, it goes on from where that one ended, so that
  // each end tag of deeply nested markup doesn't walk back over all those before it)
  function trimTrailingWhitespace(index, nextTag) {
    if (!_canTrimWhitespace(null)) {
      return;
    }
    const visited = [];
    while (index >= 0) {
      if (trimPrev[index] !== undefined) {
        visited.push(index);
        index = trimPrev[index];
        continue;
      }
      const str = buffer[index];
      const match = str.match(/^<\/([\w:-]+)>$/);
      if (match) {
        if (!_canTrimWhitespace(match[1])) {
          break;
        }
        visited.push(index);
        index--;
      } else if (str.endsWith('>') || (buffer[index] = collapseWhitespaceSmart(str, null, nextTag, options))) {
        break;
      } else {
        visited.push(index);
        index--;
      }
    }
    for (let i = 0; i < visited.length; i++) {
      trimPrev[visited[i]] = index;
    }
  }

  // look for trailing whitespaces from previously processed text
  // which may not be trimmed due to a following comment or an empty
  // element which has now been removed
  function squashTrailingWhitespace(nextTag) {
    let charsIndex = buffer.length - 1;
    if (buffer.length > 1) {
      const item = buffer[buffer.length - 1];
      if (/^(?:<!|$)/.test(item) && item.indexOf(uidIgnore) === -1) {
        charsIndex--;
      }
    }
    trimTrailingWhitespace(charsIndex, nextTag);
  }

  const parser = new HTMLParser(value, {
    partialMarkup,
    continueOnParseError: options.continueOnParseError,
    customAttrAssign: options.customAttrAssign,
    customAttrSurround: options.customAttrSurround,
    html5: options.html5,
    toSource: placeholders.markers.length ? placeholders.toSource : undefined,

    start: async function (tag, attrs, unary, unarySlash, autoGenerated, written) {
      if (tag.toLowerCase() === 'svg') {
        options = Object.create(options);
        options.caseSensitive = true;
        options.keepClosingSlash = true;
        options.name = identity;
      }
      tag = options.name(tag);
      currentTag = tag;
      charsPrevTag = tag;
      if (!inlineTextTags.has(tag)) {
        currentChars = '';
      }
      hasChars = false;
      currentAttrs = attrs;

      let optional = options.removeOptionalTags;
      if (optional) {
        const htmlTag = htmlTags.has(tag);
        // <html> may be omitted if first thing inside is not comment
        // <head> may be omitted if first thing inside is an element
        // <body> may be omitted if first thing inside is not space, comment, <meta>, <link>, <script>, <style> or <template>
        // <colgroup> may be omitted if first thing inside is <col>
        // <tbody> may be omitted if first thing inside is <tr>
        if (htmlTag && canRemoveParentTag(optionalStartTag, tag)) {
          removeStartTag();
        }
        optionalStartTag = '';
        // end-tag-followed-by-start-tag omission rules
        if (htmlTag && canRemovePrecedingTag(optionalEndTag, tag)) {
          removeEndTag();
          // <colgroup> cannot be omitted if preceding </colgroup> is omitted
          // <tbody> cannot be omitted if preceding </tbody>, </thead> or </tfoot> is omitted
          optional = !isStartTagMandatory(optionalEndTag, tag);
        }
        optionalEndTag = '';
      }

      // set whitespace flags for nested tags (eg. <code> within a <pre>)
      if (options.collapseWhitespace) {
        if (!stackNoTrimWhitespace.length) {
          squashTrailingWhitespace(tag);
        }
        if (!unary) {
          if (!_canTrimWhitespace(tag, attrs) || stackNoTrimWhitespace.length) {
            stackNoTrimWhitespace.push(tag);
          }
          if (!_canCollapseWhitespace(tag, attrs) || stackNoCollapseWhitespace.length) {
            stackNoCollapseWhitespace.push(tag);
          }
        }
      }

      // Browsers ignore the slash of a start tag here, so that, with one, the element is
      // taken to stay open
      if (fallback.has(tag)) {
        const lowerTag = tag.toLowerCase();
        fallbackDepth++;
        fallbackCounts.set(lowerTag, (fallbackCounts.get(lowerTag) || 0) + 1);
      }

      const openTag = '<' + tag;
      // `written` includes the slash, if there is one
      const hasUnarySlash = written === undefined && unarySlash && options.keepClosingSlash;

      bufferPush(openTag);

      if (written !== undefined) {
        // Template code holds the quote of a value, so that browsers read the attributes as
        // written only
        buffer.push(buffer.pop() + placeholders.toSource(written));
      } else {
        if (options.sortAttributes) {
          options.sortAttributes(tag, attrs);
        }

        const parts = [];
        for (let i = attrs.length, isLast = true; --i >= 0;) {
          const normalized = await normalizeAttr(attrs[i], attrs, tag, options, placeholders);
          if (normalized) {
            parts.unshift(buildAttr(normalized, hasUnarySlash, options, isLast, placeholders));
            isLast = false;
          }
        }
        if (parts.length > 0) {
          buffer.push(' ');
          buffer.push.apply(buffer, parts);
        } else if (optional && optionalStartTags.has(tag)) {
          // start tag must never be omitted if it has any attributes
          optionalStartTag = tag;
        }
      }

      buffer.push(buffer.pop() + (hasUnarySlash ? '/' : '') + '>');

      if (autoGenerated && !options.includeAutoGeneratedTags) {
        removeStartTag();
        optionalStartTag = '';
      }
    },
    end: function (tag, attrs, autoGenerated) {
      if (tag.toLowerCase() === 'svg') {
        options = Object.getPrototypeOf(options);
      }
      tag = options.name(tag);

      // check if current tag is in a whitespace stack
      if (options.collapseWhitespace) {
        if (stackNoTrimWhitespace.length) {
          if (tag === stackNoTrimWhitespace[stackNoTrimWhitespace.length - 1]) {
            stackNoTrimWhitespace.pop();
          }
        } else {
          squashTrailingWhitespace('/' + tag);
        }
        if (stackNoCollapseWhitespace.length &&
          tag === stackNoCollapseWhitespace[stackNoCollapseWhitespace.length - 1]) {
          stackNoCollapseWhitespace.pop();
        }
      }

      if (fallbackDepth) {
        const lowerTag = tag.toLowerCase();
        const count = fallbackCounts.get(lowerTag);
        if (count) {
          fallbackDepth--;
          fallbackCounts.set(lowerTag, count - 1);
        }
      }

      let isElementEmpty = false;
      if (tag === currentTag) {
        currentTag = '';
        isElementEmpty = !hasChars;
      }

      if (options.removeOptionalTags) {
        // <html>, <head> or <body> may be omitted if the element is empty
        if (isElementEmpty && topLevelTags.has(optionalStartTag)) {
          removeStartTag();
        }
        optionalStartTag = '';
        // </html> or </body> may be omitted if not followed by comment
        // </head> may be omitted if not followed by space or comment
        // </p> may be omitted if no more content in non-</a> parent
        // except for </dt> or </thead>, end tags may be omitted if no more content in parent element
        if (htmlTags.has(tag) && optionalEndTag && !trailingTags.has(optionalEndTag) && (optionalEndTag !== 'p' || !pInlineTags.has(tag))) {
          removeEndTag();
        }
        optionalEndTag = optionalEndTags.has(tag) ? tag : '';
      }

      if (options.removeEmptyElements && isElementEmpty && canRemoveElement(tag, attrs)) {
        // remove last "element" from buffer
        removeStartTag();
        optionalStartTag = '';
        optionalEndTag = '';
      } else {
        if (autoGenerated && !options.includeAutoGeneratedTags) {
          optionalEndTag = '';
        } else {
          bufferPush('</' + tag + '>');
        }
        charsPrevTag = '/' + tag;
        if (!inlineTags.has(tag)) {
          currentChars = '';
        } else if (isElementEmpty) {
          currentChars += '|';
        }
      }
    },
    chars: async function (text, prevTag, nextTag) {
      prevTag = prevTag === '' ? 'comment' : prevTag;
      nextTag = nextTag === '' ? 'comment' : nextTag;
      // Whether decoding the text would write template delimiters, so that it stays as written
      let keepsDelimiters = false;
      if (options.decodeEntities && text && !specialContentTags.has(currentTag)) {
        const decoded = decodeHTML(text);
        // Text is written with every `<` escaped again
        keepsDelimiters = formsDelimitersEscaped(text, decoded, options.delimiters);
        if (!keepsDelimiters) {
          text = decoded;
        }
      }
      if (options.collapseWhitespace) {
        if (!stackNoTrimWhitespace.length) {
          if (prevTag === 'comment') {
            const prevComment = buffer[buffer.length - 1];
            if (prevComment.indexOf(uidIgnore) === -1) {
              if (!prevComment) {
                prevTag = charsPrevTag;
              }
              if (buffer.length > 1 && (!prevComment || (!options.conservativeCollapse && currentChars.endsWith(' ')))) {
                const charsIndex = buffer.length - 2;
                const prevChars = buffer[charsIndex];
                const trimmedPrev = prevChars.trimEnd();
                if (trimmedPrev.length < prevChars.length) {
                  text = prevChars.slice(trimmedPrev.length) + text;
                  buffer[charsIndex] = trimmedPrev;
                }
              }
            }
          }
          if (prevTag) {
            if (prevTag === '/nobr' || prevTag === 'wbr') {
              if (/^\s/.test(text)) {
                let tagIndex = buffer.length - 1;
                while (tagIndex > 0 && buffer[tagIndex].lastIndexOf('<' + prevTag) !== 0) {
                  tagIndex--;
                }
                trimTrailingWhitespace(tagIndex - 1, 'br');
              }
            } else if (inlineTextTags.has(prevTag.charAt(0) === '/' ? prevTag.slice(1) : prevTag)) {
              text = collapseWhitespace(text, options, !currentChars || endsWithWhitespace(currentChars));
            }
          }
          if (prevTag || nextTag) {
            text = collapseWhitespaceSmart(text, prevTag, nextTag, options);
          } else {
            text = collapseWhitespace(text, options, true, true);
          }
          if (!text && endsWithWhitespace(currentChars) && prevTag && prevTag.charAt(0) === '/') {
            trimTrailingWhitespace(buffer.length - 1, nextTag);
          }
        }
        if (!stackNoCollapseWhitespace.length && nextTag !== 'html' && !(prevTag && nextTag)) {
          text = collapseWhitespace(text, options, false, false, true);
        }
      }
      if (options.processScripts && specialContentTags.has(currentTag)) {
        const processed = await processScript(text, options, currentTag, currentAttrs, placeholders);
        if (!endsFallback(processed)) {
          text = processed;
        }
      }
      if (isExecutableScript(currentTag, currentAttrs)) {
        const minified = await minifyCode(options.minifyJS, text, undefined, placeholders);
        if (!endsFallback(minified)) {
          text = minified;
        }
      }
      if (isStyleSheet(currentTag, currentAttrs)) {
        const minified = await minifyCode(options.minifyCSS, text, undefined, placeholders, true);
        if (!endsFallback(minified)) {
          text = minified;
        }
      }
      if (options.removeOptionalTags && text) {
        // <html> may be omitted if first thing inside is not comment
        // <body> may be omitted if first thing inside is not space, comment, <meta>, <link>, <script>, <style> or <template>
        if (optionalStartTag === 'html' || (optionalStartTag === 'body' && !/^\s/.test(text))) {
          removeStartTag();
        }
        optionalStartTag = '';
        // </html> or </body> may be omitted if not followed by comment
        // </head>, </colgroup> or </caption> may be omitted if not followed by space or comment
        if (compactTags.has(optionalEndTag) || (looseTags.has(optionalEndTag) && !/^\s/.test(text))) {
          removeEndTag();
        }
        optionalEndTag = '';
      }
      charsPrevTag = /^\s*$/.test(text) ? prevTag : 'comment';
      if (options.decodeEntities && text && !keepsDelimiters && !specialContentTags.has(currentTag)) {
        // Escape any `&` symbols that start either:
        // 1) a legacy named character reference (i.e. one that doesn't end with `;`)
        // 2) or any other character reference (i.e. one that does end with `;`)
        // 3) or a numeric character reference (which needs no `;`)
        // Note that `&` can be escaped as `&amp`, without the semi-colon.
        // https://mathiasbynens.be/notes/ambiguous-ampersands
        text = text.replace(reLegacyEntities, '&amp$1').replace(/</g, '&lt;');
      }
      // What was between this text and the one before is gone, so that they must not form
      // template delimiters (`{<!-- -->{`); template code itself is still a placeholder here
      if (text && removed && !specialContentTags.has(currentTag)) {
        const before = getTextBefore(options.delimiters.reach + 1);
        if (before) {
          text = escapeJunction(before, text, options.delimiters, reUnescapable);
        }
      }
      if (replaceUid && options.collapseWhitespace && stackNoTrimWhitespace.length) {
        text = replaceUid(text, function (match, prefix, index) {
          return ignoredCustomMarkupChunks[+index][0];
        });
      }
      // Only how the text so far ends is looked at, so that, without the rest, checking it doesn't
      // take longer the longer it gets
      currentChars = (currentChars + text).slice(-1);
      if (text) {
        hasChars = true;
      } else {
        // Text that collapsed to nothing is removed, too
        removed = true;
      }
      // Script and style sheet content is no text a `<` could be kept as
      bufferPush(text, !specialContentTags.has(currentTag));
    },
    // `markup` is what a bogus comment (`<!x>`, `</ x>`) is written as where it is kept
    comment: async function (text, nonStandard, markup) {
      // The markers of an `htmlmin:ignore` block go, so a `<` kept as text would join what it holds
      if (openLtIndex !== -1 && uidIgnorePlaceholderPattern) {
        const match = uidIgnorePlaceholderPattern.exec(text);
        if (match && reJoinsLt.test(ignoredMarkupChunks[+match[1]])) {
          let index = buffer.length - 1;
          while (index > 0 && !buffer[index]) {
            index--;
          }
          if (index >= 0 && /<$/.test(buffer[index])) {
            buffer[index] = buffer[index].slice(0, -1) + '&lt;';
          }
        }
      }

      const prefix = nonStandard ? '<!' : '<!--';
      const suffix = nonStandard ? '>' : '-->';
      if (!markup && isConditionalComment(text)) {
        const cleaned = await cleanConditionalComment(text, options, placeholders);
        text = prefix + (endsFallback(cleaned) ? text : cleaned) + suffix;
      } else if (options.removeComments) {
        if (isIgnoredComment(text, options)) {
          text = markup || '<!--' + text + '-->';
        } else {
          text = '';
          removed = true;
        }
      } else {
        text = markup || prefix + text + suffix;
      }
      if (options.removeOptionalTags && text) {
        // preceding comments suppress tag omissions
        optionalStartTag = '';
        optionalEndTag = '';
      }
      bufferPush(text);
    },
    doctype: function (doctype) {
      bufferPush(options.useShortDoctype
        ? '<!doctype' +
        (options.removeTagWhitespace ? '' : ' ') + 'html>'
        : collapseWhitespaceAll(doctype));
    },
    // The rest, from where browsers end a `noscript`, `noframes`, or `noembed` element earlier
    // than the parser, or from markup it can't read, is kept as written
    ignore: function (text) {
      restKept = true;
      optionalStartTag = '';
      optionalEndTag = '';
      // Whitespace at the end may be content
      bufferPush(options.collapseWhitespace ? trimWhitespaceEnd(text) + inputEnd : text);
    },
    // An end tag that closes no element, which the parser drops
    strayEnd: function () {
      removed = true;
    },
    warn: function (message) {
      options.log('Warning: ' + message);
    }
  });

  await parser.parse();

  if (options.removeOptionalTags) {
    // <html> may be omitted if first thing inside is not comment
    // <head> or <body> may be omitted if empty
    if (topLevelTags.has(optionalStartTag)) {
      removeStartTag();
    }
    // except for </dt> or </thead>, end tags may be omitted if no more content in parent element
    if (optionalEndTag && !trailingTags.has(optionalEndTag)) {
      removeEndTag();
    }
  }
  if (options.collapseWhitespace && !restKept) {
    squashTrailingWhitespace('br');
  }

  // URLs of other markup do not hold these placeholders
  if (uidAttr && options.minifyURLs.fragmentMarkers) {
    const fragmentMarkers = options.minifyURLs.fragmentMarkers;
    fragmentMarkers.splice(fragmentMarkers.indexOf(uidAttr), 1);
  }

  return joinResultSegments(buffer, options, restKept, replaceUid
    ? function (str) {
      return replaceUid(str, function (match, prefix, index, suffix) {
        let chunk = ignoredCustomMarkupChunks[+index][0];
        if (options.collapseWhitespace) {
          if (prefix !== '\t') {
            chunk = prefix + chunk;
          }
          if (suffix !== '\t') {
            chunk += suffix;
          }
          return collapseWhitespace(chunk, {
            preserveLineBreaks: options.preserveLineBreaks,
            conservativeCollapse: !options.trimCustomFragments
          }, /^[ \n\r\t\f]/.test(chunk), /[ \n\r\t\f]$/.test(chunk));
        }
        return chunk;
      });
    }
    : identity, uidIgnore
    ? function (str) {
      return str.replace(new RegExp('<!--' + uidIgnore + '([0-9]+)-->', 'g'), function (match, index) {
        return ignoredMarkupChunks[+index];
      });
    }
    : identity);
}

function joinResultSegments(results, options, keepsEnd, restoreCustom, restoreIgnore) {
  let str;
  const maxLineLength = options.maxLineLength;
  const noNewlinesBeforeTagClose = options.noNewlinesBeforeTagClose;

  if (maxLineLength) {
    let line = ''; const lines = [];
    // Where the last `>` of what is left of the first entry is, so that what is left after each
    // line break is not searched to its end again for the `>` that ends an end tag
    let lastGt = results.length ? results[0].lastIndexOf('>') : -1;
    while (results.length) {
      const len = line.length;
      const end = results[0].indexOf('\n');
      // What `endTag` matches: a name read as far as it goes, with a `>` after it
      const head = noNewlinesBeforeTagClose && results[0].match(endTagHead);
      const isClosingTag = Boolean(head) && lastGt >= head[0].length;
      const shouldKeepSameLine = noNewlinesBeforeTagClose && isClosingTag;

      if (end < 0) {
        line += restoreIgnore(restoreCustom(results.shift()));
        lastGt = results.length ? results[0].lastIndexOf('>') : -1;
      } else {
        line += restoreIgnore(restoreCustom(results[0].slice(0, end)));
        results[0] = results[0].slice(end + 1);
        lastGt -= end + 1;
      }
      if (len > 0 && line.length > maxLineLength && !shouldKeepSameLine) {
        lines.push(line.slice(0, len));
        line = line.slice(len);
      } else if (end >= 0) {
        lines.push(line);
        line = '';
      }
    }
    if (line) {
      lines.push(line);
    }
    str = lines.join('\n');
  } else {
    str = restoreIgnore(restoreCustom(results.join('')));
  }
  if (!options.collapseWhitespace) {
    return str;
  }
  // Whitespace at the end of what was kept as written may be content
  const kept = keepsEnd ? trimWhitespaceEnd(str) : str;
  return collapseWhitespace(kept, options, true, !keepsEnd) + str.slice(kept.length);
}

export const minify = async function (value, options) {
  const start = Date.now();
  options = processOptions(options || {});
  const result = await minifyHTML(value, options);
  options.log('minified in: ' + (Date.now() - start) + 'ms');
  return result;
};

export default { minify };
