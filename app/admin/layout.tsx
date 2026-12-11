"use client";

import { useSession, signOut } from "next-auth/react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { Logo, Avatar } from "../components";

const navItems = [
  { href: "/admin", label: "Dashboard", icon: "📊" },
  { href: "/admin/users", label: "Users", icon: "👤" },
  { href: "/admin/invites", label: "Invitations", icon: "✉️" },
  { href: "/admin/keys", label: "Keys", icon: "🔑" },
  { href: "/admin/versions", label: "Versions", icon: "🛑" },
  { href: "/admin/analytics", label: "Analytics", icon: "📈" },
  { href: "/admin/services", label: "Services", icon: "🔗" },
  { href: "/admin/support", label: "Support", icon: "💬" },
  { href: "/admin/waitlist", label: "Waitlist", icon: "📬" },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const pathname = usePathname();

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-[#5e5e5e]">Loading...</p>
      </div>
    );
  }

  if (!session?.user?.isAdmin) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center px-6">
        <Logo size={64} />
        <h1 className="text-2xl font-bold mt-6 mb-2">Admin Access Required</h1>
        <p className="text-[#5e5e5e] text-center max-w-md">
          You need admin privileges to access this page. Sign in with an admin account or contact the site owner.
        </p>
        <Link href="/" className="mt-6 text-sm text-[#0061aa] hover:text-[#004d88]">
          &larr; Back to makobot.com
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex">
      {/* Sidebar */}
      <aside className="w-64 bg-[#f8f9fb] border-r border-[#dbdbdb] flex flex-col">
        <div className="p-5 border-b border-[#dbdbdb]">
          <Link href="/" className="flex items-center gap-3">
            <Logo size={32} />
            <div>
              <p className="text-sm font-bold text-[#333333]">MakoBot</p>
              <p className="text-xs text-[#666666]">Admin Dashboard</p>
            </div>
          </Link>
        </div>

        <nav aria-label="Admin" className="flex-1 p-4">
          {navItems.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-3 px-4 py-3 rounded-lg mb-1 text-sm transition-colors ${
                  active
                    ? "bg-[#0061aa]/10 text-[#0061aa] font-medium"
                    : "text-[#5e5e5e] hover:bg-[#dbdbdb]/50 hover:text-[#333333]"
                }`}
              >
                {/* Decoration only: screen readers read the label, not the emoji (audit round 3, Claude L9). */}
                <span className="text-base" aria-hidden="true">
                  {item.icon}
                </span>
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#dbdbdb]">
          <div className="flex items-center gap-3">
            <Avatar src={session.user.image} name={session.user.name} size={32} />
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#333333] truncate">{session.user.name}</p>
              <p className="text-xs text-[#666666] truncate">{session.user.email}</p>
            </div>
          </div>
          <div className="flex gap-3 mt-3">
            <Link href="/" className="text-xs text-[#666666] hover:text-[#0061aa] transition-colors">
              &larr; Main Site
            </Link>
            <button onClick={() => signOut({ callbackUrl: "/" })} className="text-xs text-[#666666] hover:text-[#DC2626] transition-colors ml-auto">
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Main content */}
      <main className="flex-1 overflow-auto">
        <div className="p-8">{children}</div>
      </main>
    </div>
  );
}
