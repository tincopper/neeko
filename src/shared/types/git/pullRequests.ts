export interface PrLabel {
  name: string;
  color: string;
}

export interface PRListItem {
  number: number;
  title: string;
  state: string;
  author: string;
  headRefName: string;
  baseRefName: string;
  createdAt: string;
  isCrossRepository: boolean;
  headRepositoryOwner: string;
  commentCount?: number;
  labels: PrLabel[];
  assignees: { login: string }[];
}

export interface PRStatusCheck {
  __typename: string;
  name?: string;
  status?: string;
  conclusion?: string;
  detailsUrl?: string;
}

export interface PRInfo {
  number: number;
  title: string;
  state: string;
  body: string | null;
  author: string;
  headRefName: string;
  baseRefName: string;
  url: string;
  createdAt: string;
  mergeable: string | null;
  mergeStateStatus: string | null;
  isDraft: boolean;
  isCrossRepository: boolean;
  statusCheckRollup: PRStatusCheck[] | null;
  mergeCommit?: {
    oid: string;
  } | null;
  mergedBy?: { login: string; avatarUrl?: string } | null;
  closedBy?: { login: string; avatarUrl?: string } | null;
  mergedAt?: string | null;
  closedAt?: string | null;
}

export interface PRMergeResult {
  success: boolean;
  message: string;
}

export interface PRFileChange {
  path: string;
  status: 'added' | 'removed' | 'modified' | 'renamed';
  additions: number;
  deletions: number;
}

export interface PRCommit {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  timestamp: string;
}

// ─── PR Comment Types ───────────────────────────────────────────────────────

export interface CommentReaction {
  emoji: string;
  count: number;
  userReacted: boolean;
}

export interface PRComment {
  id: string;
  author: string;
  authorAvatar?: string;
  body: string;
  createdAt: string;
  updatedAt?: string;
  reactions?: CommentReaction[];
}

export interface PRReviewComment {
  id: string;
  author: string;
  authorAvatar?: string;
  body: string;
  path: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
  commitId: string;
  createdAt: string;
  updatedAt?: string;
}
