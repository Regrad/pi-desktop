export interface WorkspaceFile {
  root: string;
  path: string;
  relativePath: string;
}

export type WorkspaceFilePreview =
  | { kind: "text"; content: string; truncated: boolean }
  | { kind: "image"; src: string }
  | { kind: "unsupported" };

export interface WorktreeOptions {
  branches: string[];
  currentBranch?: string;
}

export interface ConversationWorktree {
  root: string;
  path: string;
  branch: string;
  baseBranch: string;
  initialCommit: string;
}
