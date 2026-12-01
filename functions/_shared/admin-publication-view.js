import { canEditPublication, canDeletePublication, resolveUserId } from "../../src/lib/rbac.ts";
// Keep ownership identifiers inside the authorization boundary, including in
// authenticated CRUD responses. The UI needs decisions, not account IDs.
export function adminPublicationView(publication, user) {
  const { authorId, updatedBy, ...view } = publication;
  return { ...view, permissions: {
    edit: canEditPublication(user.role, resolveUserId(user), publication),
    delete: canDeletePublication(user.role, resolveUserId(user), publication),
  } };
}
