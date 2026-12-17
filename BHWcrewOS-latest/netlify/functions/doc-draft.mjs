// Served at /.netlify/functions/doc-draft. The request handling lives in
// lib/ai/doc-draft.js; this entry point uses the modern function runtime.
import legacy from "./lib/ai/doc-draft.js";
import { toV2 } from "./lib/ai/v2-adapter.mjs";

export default toV2(legacy.run);
