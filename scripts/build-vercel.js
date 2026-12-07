const fs = require("fs");
const path = require("path");

const source = path.join(__dirname, "..", "public");
const output = path.join(__dirname, "..", "dist");

fs.mkdirSync(output, { recursive: true });
fs.cpSync(source, output, { recursive: true });
console.log("Copied frontend assets to dist for Vercel static deployment.");
