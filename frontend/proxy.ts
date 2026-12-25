import { NextResponse, type NextRequest } from "next/server";

/**
 * Navitravel CRM — server-side auth boundary.
 *
 * The CRM has no public pages: everything except /login requires the
 * HttpOnly session cookie `Navitravel.auth`. Only the cookie's presence is
 * checked here (first barrier); validity, revocation and permissions are
 * enforced by the backend on every API call, and the client Shell sends an
 * invalid session back to /login.
 */
const AUTH_COOKIE = "navitravel.auth";
const LOGIN_URL = "/login";
const PUBLIC_PATHS = [LOGIN_URL];

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next();
  }
  const authed = req.cookies.get(AUTH_COOKIE)?.value;
  if (!authed) {
    const login = req.nextUrl.clone();
    login.pathname = LOGIN_URL;
    login.search = "";
    if (pathname !== "/") login.searchParams.set("next", pathname);
    return NextResponse.redirect(login);
  }
  if (pathname === "/") {
    const home = req.nextUrl.clone();
    home.pathname = "/app/dashboard";
    return NextResponse.redirect(home);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|svg|ico|webp)$).*)"],
};

