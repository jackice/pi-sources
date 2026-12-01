# Request A/B evidence

Commands:

```bash
node scripts/p0/run-p0.mjs --label ab-real --scenario sources --extension dist/index.js --evidence-dir .p0/ab-real
node scripts/p0/run-p0.mjs --label ab-base --scenario sources --evidence-dir .p0/ab-base
node scripts/p0/run-p0.mjs --label p0-compat  --scenario sources --extension dist/index.js --extension "$HOME/.pi/agent/npm/node_modules/@jackice/hashline/index.ts" --extension "$HOME/.pi/agent/npm/node_modules/@jackice/pi-tool-ui/dist/index.js"
node scripts/p0/run-p0.mjs --label p0-compat2 --scenario sources --extension "$HOME/.pi/agent/npm/node_modules/@jackice/hashline/index.ts" --extension "$HOME/.pi/agent/npm/node_modules/@jackice/pi-tool-ui/dist/index.js" --extension dist/index.js
```

Comparison normalizes dynamic ports, Surf session names and tab ids, then diffs the three captured
provider requests. Result: no differences for A/B (A32) and no differences for either middleware
order against its disabled baseline (A29). Captures remain in the git-ignored `.p0/` directory;
`pnpm test:integration` and `pnpm test:compat` re-run the underlying paths.
