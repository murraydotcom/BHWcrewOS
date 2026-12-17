// Served at /.netlify/functions/disability-analyze. The request handling lives in
// lib/ai/disability-analyze.js; this entry point uses the modern function runtime.
import legacy from "./lib/ai/disability-analyze.js";
import { toV2 } from "./lib/ai/v2-adapter.mjs";

export default toV2(legacy.run);
