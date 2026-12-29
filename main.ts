// Sandbox entrypoint: copy the bind-by-receipt file to /output.
// Nothing else written here is scored; the live bot runs outside the
// sandbox against predicted.gg (see node/bot.mjs).
import { copyFileSync, mkdirSync } from "node:fs";
mkdirSync("/output", { recursive: true });
copyFileSync("/bot/PREDICTED.json", "/output/PREDICTED.json");
