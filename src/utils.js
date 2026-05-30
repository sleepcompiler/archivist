// ─── LIGHTWEIGHT MARKDOWN PARSER & HIGHLIGHTER ───

/**
 * Perform simple syntax highlighting on raw code blocks
 */
export function highlightCode(code, lang) {
  if (!lang) return code;
  const l = lang.toLowerCase();
  
  // Basic escaping of code characters
  let escaped = code
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  if (['js', 'javascript', 'ts', 'typescript', 'rust', 'rs', 'cpp', 'c', 'json'].includes(l)) {
    // Regex for highlights
    const keywords = /\b(const|let|var|function|return|if|else|for|while|match|fn|pub|use|struct|enum|impl|import|export|from|class|new|async|await|default|switch|case|break)\b/g;
    const types = /\b(String|str|u32|i32|u64|usize|Vec|Option|Result|bool|void|int|char|float|true|false|null|undefined)\b/g;
    const strings = /(["'`])(.*?)\1/g;
    const comments = /(\/\/.*$|\/\*[\s\S]*?\*\/)/gm;

    escaped = escaped
      .replace(comments, '<span class="code-comment">$1</span>')
      .replace(strings, '<span class="code-string">$1$2$1</span>')
      .replace(keywords, '<span class="code-keyword">$1</span>')
      .replace(types, '<span class="code-type">$1</span>');
  }
  
  return escaped;
}

/**
 * Basic regex markdown parser (Offline & Lightweight)
 */
export function parseMarkdown(md) {
  if (!md) return '';
  
  // Normalize line endings
  let html = md.replace(/\r\n/g, '\n');
  
  // Code blocks first (to prevent double-parsing internal markers)
  const codeBlocks = [];
  html = html.replace(/```(\w*)\n([\s\S]*?)```/g, (match, lang, code) => {
    const placeholder = `___CODE_BLOCK_PLACEHOLDER_${codeBlocks.length}___`;
    codeBlocks.push({ lang, code: code.trim() });
    return placeholder;
  });

  // Escaping inline tags
  html = html
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Restore Code Blocks with Syntax Highlighting
  codeBlocks.forEach((block, idx) => {
    const highlighted = highlightCode(block.code, block.lang);
    const codeTag = `<pre class="lang-${block.lang}"><code>${highlighted}</code></pre>`;
    html = html.replace(`___CODE_BLOCK_PLACEHOLDER_${idx}___`, codeTag);
  });

  // Headers (multiline matches)
  html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');
  html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
  html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');

  // Blockquotes
  html = html.replace(/^\> (.*$)/gim, '<blockquote>$1</blockquote>');

  // Inline styling (Bold / Italic / Code)
  html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.*?)\*/g, '<em>$1</em>');
  html = html.replace(/__(.*?)__/g, '<strong>$1</strong>');
  html = html.replace(/_(.*?)_/g, '<em>$1</em>');
  html = html.replace(/`(.*?)`/g, '<code>$1</code>');

  // Lists
  // Bullet lists: - item
  html = html.replace(/^\s*-\s+(.*$)/gim, '<ul><li>$1</li></ul>');
  html = html.replace(/<\/ul>\n<ul>/g, ''); // merge lists
  html = html.replace(/<\/ul>\s*<ul>/g, '');

  // Ordered lists: 1. item
  html = html.replace(/^\s*\d+\.\s+(.*$)/gim, '<ol><li>$1</li></ol>');
  html = html.replace(/<\/ol>\n<ol>/g, ''); // merge lists
  html = html.replace(/<\/ol>\s*<ol>/g, '');

  // Links
  html = html.replace(/\[(.*?)\]\((.*?)\)/g, '<a href="$2" target="_blank">$1</a>');

  // Horizontal rules
  html = html.replace(/^---$/gim, '<hr>');

  // Paragraph blocks (split by double newline, skip block elements)
  const blocks = html.split('\n\n');
  const parsedBlocks = blocks.map(block => {
    const trimmed = block.trim();
    if (trimmed.startsWith('<h') || 
        trimmed.startsWith('<pre') || 
        trimmed.startsWith('<blockquote') || 
        trimmed.startsWith('<ul') || 
        trimmed.startsWith('<ol') || 
        trimmed.startsWith('<hr')) {
      return trimmed;
    }
    // Replace single newlines with br in paragraphs
    const paragraphed = trimmed.replace(/\n/g, '<br>');
    return paragraphed ? `<p>${paragraphed}</p>` : '';
  });

  return parsedBlocks.join('\n');
}

/**
 * Format timestamps into neat readable date lines
 */
export function formatDate(timestampSec) {
  const date = new Date(timestampSec * 1000);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });
}
