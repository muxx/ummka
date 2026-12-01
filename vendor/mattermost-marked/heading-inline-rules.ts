// Marked fork used by Mattermost WebApp 12.1.0 (467bc9e99fc75d69424188dfbea7fe0409a9fc15).
// GFM inline rules from lib/marked.js inline.gfm, plus the trailing
// punctuation removed by InlineLexer.output after a URL match.
// Copyright (c) 2011-2014 Christopher Jeffrey. See public/licenses/mattermost-marked.txt.
export const headingInlineRules = {
  del: /^~~(?=\S)([\s\S]*?\S)~~/,
  url: /^((?:[A-Za-z][A-Za-z\d.+-]*:(?:\/{1,3}|[\p{L}\d%+])|www\d{0,3}[.]|[\p{L}\d.-]+[.]\p{L}{2,4}\/)(?:\[[\da-f:]+\]|[^\s`!()\[\]\{;:'",<>?«»“”‘’\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF5E\u3001\u3002\u300C-\u3011]|[`!\[\]\{;:'",<>?«»“”‘’](?=[^\s()<>])|\((?:[^\s()<>]|(?:\([^\s()<>]+\)))*\))+)/u,
  // Use the effective text pattern after the fork's replace chain. Its www
  // lookahead reaches the prefix; the URL rule tests the complete address.
  text: /^(`+|[^`])(?:[\s\S]*?(?:(?=[\\<!\[`*~]|\b[a-z][a-z0-9.+-]{1,31}:|\bwwwd{0,3}.|\B\$|\b_|$)|[^ ](?= {2,}\n))|(?= {2,}\n))/,
  trailing: /[?!.,:*_~'"]+$/u,
};
