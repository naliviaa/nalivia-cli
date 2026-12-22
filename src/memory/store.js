import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [`
  CREATE TABLE conversations (
    id INTEGER PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL, payload TEXT NOT NULL
  );
  CREATE INDEX messages_by_conversation ON messages(conversation_id, id);
  CREATE TABLE facts (
    id INTEGER PRIMARY KEY, project TEXT, kind TEXT NOT NULL,
    content TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE search USING fts5(source UNINDEXED, ref UNINDEXED, content, tokenize = 'unicode61 remove_diacritics 2');
  INSERT INTO search(search, rank) VALUES ('secure-delete', 1);
  CREATE TRIGGER messages_deleted AFTER DELETE ON messages BEGIN
    DELETE FROM search WHERE source = 'conversa' AND ref = old.id;
  END;
  CREATE TRIGGER facts_deleted AFTER DELETE ON facts BEGIN
    DELETE FROM search WHERE source = 'memoria' AND ref = old.id;
  END;
`];

const now = () => new Date().toISOString();

export class Memory {
  constructor(file) {
    this.db = new DatabaseSync(file);
    if (file !== ':memory:') fs.chmodSync(file, 0o600);
    // secure_delete sobrescreve no arquivo o que for apagado
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 3000;');
    this.#migrate();
  }

  #transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  #migrate() {
    this.#transaction(() => {
      const { user_version: version } = this.db.prepare('PRAGMA user_version').get();
      for (const sql of MIGRATIONS.slice(version)) this.db.exec(sql);
      this.db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    });
  }

  createConversation(project, title) {
    const time = now();
    return Number(this.db.prepare('INSERT INTO conversations (project, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(project, title.replace(/\s+/g, ' ').slice(0, 80), time, time).lastInsertRowid);
  }

  addMessages(conversationId, messages) {
    this.#transaction(() => {
      const insert = this.db.prepare('INSERT INTO messages (conversation_id, role, payload) VALUES (?, ?, ?)');
      const index = this.db.prepare("INSERT INTO search (source, ref, content) VALUES ('conversa', ?, ?)");
      for (const message of messages) {
        const { lastInsertRowid } = insert.run(conversationId, message.role, JSON.stringify(message));
        if (message.role !== 'tool' && message.content) index.run(lastInsertRowid, message.content);
      }
      this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), conversationId);
    });
  }

  listConversations(project, limit = 20) {
    return this.db.prepare('SELECT id, title, updated_at FROM conversations WHERE project = ? ORDER BY updated_at DESC, id DESC LIMIT ?').all(project, limit);
  }

  getMessages(conversationId, project) {
    const found = this.db.prepare('SELECT 1 FROM conversations WHERE id = ? AND project = ?').get(conversationId, project);
    if (!found) return null;
    return this.db.prepare('SELECT payload FROM messages WHERE conversation_id = ? ORDER BY id').all(conversationId).map((r) => JSON.parse(r.payload));
  }

  deleteConversation(id, project) {
    return this.db.prepare('DELETE FROM conversations WHERE id = ? AND project = ?').run(id, project).changes > 0;
  }

  addFact(project, content, kind = 'nota') {
    return this.#transaction(() => {
      const id = Number(this.db.prepare('INSERT INTO facts (project, kind, content, created_at) VALUES (?, ?, ?, ?)')
        .run(project, kind, content, now()).lastInsertRowid);
      this.db.prepare("INSERT INTO search (source, ref, content) VALUES ('memoria', ?, ?)").run(id, content);
      return id;
    });
  }

  /** Memórias do projeto mais as globais (project nulo). */
  listFacts(project, limit = 100) {
    return this.db.prepare('SELECT id, project, kind, content FROM facts WHERE project = ? OR project IS NULL ORDER BY id DESC LIMIT ?').all(project, limit);
  }

  deleteFact(id, project) {
    return this.db.prepare('DELETE FROM facts WHERE id = ? AND (project = ? OR project IS NULL)').run(id, project).changes > 0;
  }

  search(project, text, limit = 8) {
    const words = text.match(/[\p{L}\p{N}_]+/gu);
    if (!words) return [];
    return this.db.prepare(`
      SELECT s.source, COALESCE(f.id, m.conversation_id) AS id, snippet(search, 2, '', '', '…', 24) AS excerpt
      FROM search s
      LEFT JOIN facts f ON s.source = 'memoria' AND f.id = s.ref
      LEFT JOIN messages m ON s.source = 'conversa' AND m.id = s.ref
      LEFT JOIN conversations c ON c.id = m.conversation_id
      WHERE search MATCH ? AND (c.project = ? OR (f.id IS NOT NULL AND (f.project = ? OR f.project IS NULL)))
      ORDER BY rank LIMIT ?`).all(words.map((w) => `"${w}"`).join(' OR '), project, project, limit);
  }

  clearAll() {
    this.#transaction(() => this.db.exec('DELETE FROM conversations; DELETE FROM facts; DELETE FROM search;'));
    this.db.exec("INSERT INTO search(search) VALUES ('optimize')");
    this.db.exec('VACUUM');
  }

  close() { this.db.close(); }
}
