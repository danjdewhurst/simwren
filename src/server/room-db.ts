/** One host owns the schema until close. Save rows and the room row commit together. */
export interface RoomDatabase {
  load(limit?: number): Promise<{ id: string; data: string }[]>;
  read(gameId: string, key: string): Promise<string | undefined>;
  commit(id: string, data: string, gameId: string, saves: { key: string; text: string }[]): Promise<void>;
  remove(id: string): Promise<void>;
  close(): Promise<void>;
}
