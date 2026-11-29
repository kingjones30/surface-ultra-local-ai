export interface TextPart {
  page: number | null;
  text: string;
}

export interface DraftChunk {
  text: string;
  page: number | null;
  pageEnd: number | null;
}

export interface StoredChunk {
  id: string;
  fileId: string;
  fileName: string;
  page: number | null;
  pageEnd: number | null;
  text: string;
}

export type FileStatus = 'ready' | 'error';

export interface StoredFile {
  id: string;
  name: string;
  path: string;
  status: FileStatus;
  error: string | null;
  pages: number | null;
  chunks: number;
  seconds: number;
  updatedAt: string;
}

export interface CollectionData {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  dim: number | null;
  files: StoredFile[];
  chunks: StoredChunk[];
}

export interface Passage {
  n: number;
  chunkId: string;
  fileName: string;
  page: number | null;
  pageEnd: number | null;
  text: string;
  score: number | null;
}
