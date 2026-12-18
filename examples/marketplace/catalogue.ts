export type Release = {
  id: string;
  title: string;
  kind: "Model" | "Script" | "Template" | "Environment";
  preview: string;
  creator: string;
  licence: string;
  version: number;
  engine: string;
  withdrawn?: boolean;
  file: string;
  hash: string;
};

export const engine = "0.1.0";
const attribution = { creator: "Simwren contributors", licence: "MIT", engine };
const peak = { ...attribution, id: "summit", title: "Amber Peak", kind: "Model", file: "peak.obj" } as const;

export const catalogue: Release[] = [
  {
    ...peak,
    version: 1,
    preview: "Low pyramid · 5 vertices · 6 triangles",
    hash: "1ded33463702f6e73c8a07054c203ca99ed7ff9e60c932a130487a1fdcd2ae70",
  },
  {
    ...peak,
    version: 2,
    preview: "Tall pyramid · 5 vertices · 6 triangles",
    hash: "2d75f037628d6bce61cd5d3bf4304b6eb02e7078739c7b550616727abf9599d8",
  },
  {
    ...attribution,
    id: "crossing",
    title: "The Crossing",
    kind: "Template",
    version: 1,
    preview: "5 × 3 tile map · one bridge over water",
    file: "crossing.json",
    hash: "581ec7ca88bd0ef4eab723f520f0cc21c7754e729a04685281d23e5deb0bd3ed",
  },
  {
    ...attribution,
    id: "mist",
    title: "West Wind",
    kind: "Environment",
    version: 1,
    preview: "600 ticks per day · wind from −3 to +2",
    file: "wind.json",
    hash: "6ea43c2623967e55dd856cc00d9671a3f1ca65321d8d42927ef5df4a824890fc",
  },
  {
    ...attribution,
    id: "pulse",
    title: "Signal Pulse",
    kind: "Script",
    version: 1,
    preview: "A triangle wave for a beacon light",
    file: "pulse.ts.txt",
    hash: "91e47b8bbb7c637b6c17055e2410c1551e2f93bbf8e33ded77431369c2be055d",
  },
  {
    ...attribution,
    id: "legacy",
    title: "Old Beacon",
    kind: "Script",
    version: 1,
    preview: "Retired beacon prototype",
    file: "beacon.ts.txt",
    withdrawn: true,
    hash: "d805c46a857b4f59abca68a8ed70640ecc479360356c7a546199053d6d99c915",
  },
];

export function search(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/);
  return catalogue.filter(item => {
    const text = [item.title, item.kind, item.creator, item.licence, item.preview, item.file, item.id]
      .join(" ")
      .toLowerCase();
    return words.every(word => text.includes(word));
  });
}
