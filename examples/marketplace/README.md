# Asset marketplace

From the repository root, run `npm ci`, then `npm run build`. Serve the checkout locally with `python3 -m http.server 8080 --bind 127.0.0.1`. Open the path `/examples/marketplace/` on that server. Use a secure context for Web Crypto. Library changes require site storage and Web Locks. Other tabs share a lock per pack. For a shared HTTPS site, publish only this directory's HTML and the compiled modules under `dist/examples/marketplace/` at the same relative paths.

Search for **model**. Select **Version 1** on Amber Peak and open **Preview & SHA-256**. Check the file, author, licence and site storage permission. Choose **Install**, select **Version 2**, then **Update**. Select version 1 again for **Roll back**. **Remove** clears this pack only. The library stores one archive per ID in local storage for this browser origin. Unknown copies block replacement until explicit removal. Site data deletion also clears the library.

**Save file** verifies the installed archive again and downloads its payload. Import the OBJ into Studio, pass the template JSON to `parseLevel` or pass the calendar JSON to `parseCalendar`. Scripts stay plain text with a final `.txt` extension. Review code before manual use. Retain the project [MIT notice](../../LICENSE) with redistributed samples.

## Curation and reports

**Report** opens a GitHub issue form with the release and hash. Review it before submission. Send vulnerabilities to the [private security form](https://github.com/danjdewhurst/simwren/security/advisories/new). For withdrawal, set `withdrawn: true` on the release in [catalogue.ts](catalogue.ts), rebuild and publish. Keep the entry so owners can remove their copy. Old Beacon demonstrates this state. The next page load with the revised catalogue blocks preview, installation, rollback to that release and export. Withdrawal cannot erase prior downloads or update disconnected copies.

The bundled catalogue and application are trusted together. A pack is one JSON string with format `simwren-pack`, version 1, a fixed file name and text content. The limit is 65,536 UTF-16 code units. Pin SHA-256 over the exact UTF-8 archive bytes after review. Add new versions in ascending order with a unique ID/version pair. Keep existing archives for rollback. Hashes detect changed data, but cannot authenticate a replaced application. No uploads, remote registry, payment service or automatic activation are involved.

## Tests

Run `node --test test/marketplace.test.ts` for validation and the engine readers. The catalogue names no target version. This test reads every pack with the engine of the same checkout instead. After a build, run `CHROME_PATH=/path/to/chrome node test/marketplace-browser.ts` for the narrow browser workflow. It uses local fixtures and never submits a report.

[Before](../../docs/assets/market-before.png) and [After](../../docs/assets/market-after.png) show the same route in headless Chrome at 1240 × 850 with empty storage. The route returned HTTP 404 before this example existed.
