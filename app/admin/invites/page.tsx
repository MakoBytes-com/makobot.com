import { redirect } from "next/navigation";

// Invitations live on the one Users page now (2026-12-11, owner: "I don't
// want two separate pages for users; I just want one"). Old links and
// bookmarks land there.
export default function AdminInvitesPage() {
  redirect("/admin/users");
}
