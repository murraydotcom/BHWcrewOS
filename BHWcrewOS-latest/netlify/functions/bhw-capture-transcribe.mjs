// Served at /.netlify/functions/bhw-capture-transcribe. The request handling lives in
// lib/ai/bhw-capture-transcribe.js; this entry point uses the modern function runtime.
import legacy from "./lib/ai/bhw-capture-transcribe.js";
import { toV2 } from "./lib/ai/v2-adapter.mjs";

export default toV2(legacy.run);
