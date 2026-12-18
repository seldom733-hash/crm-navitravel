import { redirect } from "next/navigation";

/** CRM has no public home page: the root always leads into the workspace (proxy sends anonymous users to /login). */
export default function RootPage() {
  redirect("/app/dashboard");
}
