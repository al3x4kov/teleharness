// FEAT-09.32: lazy-loaded highlight.js subset (8 languages, ~161 KB raw).
// Loaded dynamically by Markdown.jsx only when a non-streaming message contains
// a fenced code block so prose-only screens and cold start never parse it.
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import css from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import markdown from "highlight.js/lib/languages/markdown";

for (const [name, def] of Object.entries({ javascript, typescript, python, bash, json, css, xml, markdown })) {
  hljs.registerLanguage(name, def);
}

export default hljs;
