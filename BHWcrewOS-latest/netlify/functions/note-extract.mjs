// Served at /.netlify/functions/note-extract. The request handling lives in
// lib/ai/note-extract.js; this entry point uses the modern function runtime.
import legacy from "./lib/ai/note-extract.js";
import { toV2 } from "./lib/ai/v2-adapter.mjs";

export default toV2(legacy.run);
