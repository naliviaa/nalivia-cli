/** Guarda as URLs realmente consultadas. A lista exibida vem daqui, nunca do modelo. */
export class Sources {
  constructor() {
    this.known = new Set();
    this.startTurn();
  }

  startTurn() {
    this.opened = new Map();
    this.found = new Map();
  }

  static normalize(url) {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href;
  }

  addFound(results) {
    for (const { url, title } of results) {
      if (!URL.canParse(url)) continue;
      const key = Sources.normalize(url);
      this.found.set(key, title);
      this.known.add(key);
    }
  }

  addFromUser(text) {
    for (const url of text.match(/https?:\/\/[^\s<>"')]+/g) ?? []) if (URL.canParse(url)) this.known.add(Sources.normalize(url));
  }

  addOpened(url, title) {
    this.opened.set(Sources.normalize(url), title);
  }

  isKnown(url) { return this.known.has(Sources.normalize(url)); }
}
