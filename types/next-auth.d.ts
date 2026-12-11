import "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
      isAdmin?: boolean;
      /** When this session's sign-in happened, Unix seconds (0 = unknown). */
      authAt?: number;
      /** The provider this session signed in with. */
      signInProvider?: "google" | "github" | "microsoft";
    };
  }
}
