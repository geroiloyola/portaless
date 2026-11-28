// Centralized, fail-closed RBAC matrix for Portaless editorial & node roles.
// Pure module (zero Node imports, zero functions/ imports) shared across
// server endpoints, Astro admin UI, and unit tests.

export const ROLES = ["viewer", "author", "editor", "admin"] as const;
export type Role = (typeof ROLES)[number];

const ROLE_SET = new Set<string>(ROLES);

export function isValidRole(role: unknown): role is Role {
  return typeof role === "string" && ROLE_SET.has(role);
}

export function resolveUserId(
  user: { id?: string | null; username?: string | null; email?: string | null } | null | undefined
): string | null {
  if (!user || typeof user !== "object") return null;
  const raw = user.id ?? user.username ?? user.email;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function canReadAdmin(role: unknown): boolean {
  return isValidRole(role);
}

export function canUploadImages(role: unknown): boolean {
  return role === "author" || role === "editor" || role === "admin";
}

export function canCreatePublicationDraft(role: unknown): boolean {
  return role === "author" || role === "editor" || role === "admin";
}

export function canPublishOrSchedule(role: unknown): boolean {
  return role === "editor" || role === "admin";
}

export interface PublicationOwnershipTarget {
  authorId?: string | null;
  status?: string | null;
}

export function canEditPublication(
  role: unknown,
  userId: string | null | undefined,
  pub: PublicationOwnershipTarget | null | undefined
): boolean {
  if (role === "editor" || role === "admin") return true;
  if (role === "author") {
    if (!pub || !userId || !pub.authorId) return false;
    return pub.authorId === userId && pub.status === "draft";
  }
  return false;
}

export function canDeletePublication(
  role: unknown,
  userId: string | null | undefined,
  pub: PublicationOwnershipTarget | null | undefined
): boolean {
  if (role === "editor" || role === "admin") return true;
  if (role === "author") {
    if (!pub || !userId || !pub.authorId) return false;
    return pub.authorId === userId && pub.status === "draft";
  }
  return false;
}

export function canManagePagesAndProposals(role: unknown): boolean {
  return role === "editor" || role === "admin";
}

export function canTriggerPosseSyndication(role: unknown): boolean {
  return role === "editor" || role === "admin";
}

export function canManageNodeAdmin(role: unknown): boolean {
  return role === "admin";
}
