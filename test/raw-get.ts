import { once } from "node:events";
import { type IncomingMessage, request } from "node:http";

/**
 * Request a path from a local host exactly as given and read the raw response.
 * Fetch resolves dot segments such as "/assets/../game.js" before it sends a path, adds its own
 * Accept-Encoding and decodes the body.
 */
export async function rawGet(
  port: number | string,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
) {
  const sent = request({ host: "127.0.0.1", port, path, method, headers }).end();
  const [response] = (await once(sent, "response")) as [IncomingMessage];
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  return { status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) };
}
