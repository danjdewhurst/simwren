/** Isolate a name that a player gave, so a right-to-left one cannot reorder the sentence around it. */
export const isolate = (name: string) => `\u2068${name}\u2069`;

/**
 * Write a sentence as text, only when it changes. Each isolated name gets its own `bdi` element, so the page can
 * cut a long name and keep the rest of the sentence. The host removes the two isolation characters from names.
 */
export function setSentence(node: Element, text: string) {
  if (node.textContent === text) return;
  const parts = text.split(/(\u2068[^\u2069]*\u2069)/).map(part => {
    if (!part.startsWith("\u2068")) return part;
    const name = document.createElement("bdi");
    name.textContent = part;
    return name;
  });
  node.replaceChildren(...parts);
}
