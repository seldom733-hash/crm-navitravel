"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, auth, fetchSessionUser } from "@/lib/api";
import { isInternalRole, postLoginTarget } from "@/lib/routes";
import { LOCALES, useLocale, useSetLocale, type Locale } from "@/lib/i18n";

/**
 * Navitravel CRM — staff sign-in.
 *
 * The CRM is for employees only: accounts with an external role (PARTNER,
 * BUYER) are signed out right after login and shown a clear refusal. After a
 * successful login the user lands on ?next= (only /app/* paths) or on the
 * workspace home.
 */

type Copy = {
  product: string;
  tagline: string;
  points: string[];
  title: string;
  subtitle: string;
  login: string;
  loginPlaceholder: string;
  password: string;
  show: string;
  hide: string;
  submit: string;
  busy: string;
  staffOnly: string;
  forgot: string;
  invalid: string;
  rights: string;
};

const COPY: Record<Locale, Copy> = {
  ru: {
    product: "Navitravel CRM",
    tagline: "Рабочее пространство турагентства: заявки, брони, финансы и клиенты в одном месте.",
    points: [
      "Сделка от первого обращения до закрытия",
      "Расчёты с клиентами и поставщиками под контролем",
      "Доступ по ролям: каждый видит своё",
    ],
    title: "Вход для сотрудников",
    subtitle: "Используйте логин или телефон, выданные администратором.",
    login: "Логин или телефон",
    loginPlaceholder: "например, manager1",
    password: "Пароль",
    show: "Показать",
    hide: "Скрыть",
    submit: "Войти",
    busy: "Входим…",
    staffOnly: "Эта система только для сотрудников компании. Клиентам и партнёрам вход сюда закрыт.",
    forgot: "Забыли пароль? Обратитесь к администратору CRM.",
    invalid: "Неверный логин или пароль.",
    rights: "Внутренняя система. Все действия записываются в журнал аудита.",
  },
  az: {
    product: "Navitravel CRM",
    tagline: "Turizm agentliyinin iş məkanı: müraciətlər, rezervasiyalar, maliyyə və müştərilər bir yerdə.",
    points: [
      "İlk müraciətdən bağlanışa qədər sövdə",
      "Müştəri və təchizatçılarla hesablaşmalar nəzarətdə",
      "Rollara görə giriş: hər kəs özününkünü görür",
    ],
    title: "Əməkdaşlar üçün giriş",
    subtitle: "Administratorun verdiyi login və ya telefondan istifadə edin.",
    login: "Login və ya telefon",
    loginPlaceholder: "məsələn, manager1",
    password: "Şifrə",
    show: "Göstər",
    hide: "Gizlət",
    submit: "Daxil ol",
    busy: "Daxil olunur…",
    staffOnly: "Bu sistem yalnız şirkət əməkdaşları üçündür. Müştəri və tərəfdaşlar üçün giriş bağlıdır.",
    forgot: "Şifrəni unutmusunuz? CRM administratoruna müraciət edin.",
    invalid: "Login və ya şifrə yanlışdır.",
    rights: "Daxili sistem. Bütün əməliyyatlar audit jurnalına yazılır.",
  },
  en: {
    product: "Navitravel CRM",
    tagline: "The travel agency workspace: requests, bookings, finance and clients in one place.",
    points: [
      "Every deal from first contact to closing",
      "Client and supplier settlements under control",
      "Role-based access: everyone sees their own",
    ],
    title: "Staff sign-in",
    subtitle: "Use the login or phone number issued by your administrator.",
    login: "Login or phone",
    loginPlaceholder: "e.g. manager1",
    password: "Password",
    show: "Show",
    hide: "Hide",
    submit: "Sign in",
    busy: "Signing in…",
    staffOnly: "This system is for company staff only. Clients and partners cannot sign in here.",
    forgot: "Forgot your password? Contact the CRM administrator.",
    invalid: "Wrong login or password.",
    rights: "Internal system. All actions are recorded in the audit log.",
  },
};

function LoginPageInner() {
  const router = useRouter();
  const params = useSearchParams();
  const locale = useLocale();
  const setLocale = useSetLocale();
  const c = COPY[locale] ?? COPY.ru;
  const rawNext = params.get("next");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchSessionUser()
      .then((u) => {
        if (u && isInternalRole(u.role)) router.replace(postLoginTarget(u.role, rawNext));
      })
      .catch(() => undefined);
  }, [router, rawNext]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await api.post<{ accessToken: string; user: { role: string } }>("/auth/login", {
        username: username.trim(),
        password,
      });
      if (!isInternalRole(res.user.role)) {
        await api.post("/auth/logout", {}).catch(() => undefined);
        auth.clear();
        setError(c.staffOnly);
        return;
      }
      auth.setToken(res.accessToken);
      router.replace(postLoginTarget(res.user.role, rawNext));
    } catch (err) {
      const message = (err as Error).message;
      setError(/401|invalid|неверн|unauthor/i.test(message) ? c.invalid : message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-panel text-ink">
      <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <aside className="relative hidden overflow-hidden bg-[#1d2a20] text-white lg:flex lg:flex-col lg:justify-between lg:p-12">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 opacity-[0.07]"
            style={{
              backgroundImage:
                "radial-gradient(circle at 1px 1px, #ffffff 1px, transparent 0)",
              backgroundSize: "22px 22px",
            }}
          />
          <div
            aria-hidden
            className="pointer-events-none absolute -bottom-40 -right-40 h-[28rem] w-[28rem] rounded-full bg-brand/40 blur-3xl"
          />
          <div className="relative flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/navitravel-icon.png" alt="" className="h-11 w-11 object-contain" />
            <span className="text-lg font-semibold tracking-tight">{c.product}</span>
          </div>
          <div className="relative max-w-md">
            <p className="text-[2rem] font-semibold leading-tight tracking-tight">{c.tagline}</p>
            <ul className="mt-8 space-y-3">
              {c.points.map((point) => (
                <li key={point} className="flex items-start gap-3 text-[15px] text-white/80">
                  <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#9fd08f]" />
                  {point}
                </li>
              ))}
            </ul>
          </div>
          <p className="relative text-xs text-white/50">
            © {new Date().getFullYear()} Navitravel · {c.rights}
          </p>
        </aside>

        <main className="flex items-center justify-center px-5 py-12 sm:px-10">
          <div className="w-full max-w-[420px]">
            <div className="mb-10 flex items-center justify-between">
              <div className="flex items-center gap-2.5 lg:invisible">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/navitravel-icon.png" alt="" className="h-9 w-9 object-contain" />
                <span className="text-base font-semibold">{c.product}</span>
              </div>
              <div role="group" aria-label="Language" className="flex rounded-lg border border-line bg-white p-0.5 text-xs font-semibold">
                {LOCALES.map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setLocale(l)}
                    aria-pressed={l === locale}
                    className={`rounded-md px-2.5 py-1 transition-colors ${
                      l === locale ? "bg-brand text-white" : "text-ink/60 hover:text-ink"
                    }`}
                  >
                    {l.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <h1 className="text-3xl font-semibold tracking-tight" style={{ fontFamily: "var(--font-body)" }}>
              {c.title}
            </h1>
            <p className="mt-2 text-sm text-ink/65">{c.subtitle}</p>

            <form onSubmit={(e) => void submit(e)} className="mt-8 space-y-5" noValidate>
              <div>
                <label htmlFor="login" className="mb-1.5 block text-sm font-medium">
                  {c.login}
                </label>
                <input
                  id="login"
                  name="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoFocus
                  className="w-full rounded-xl border border-line bg-white px-4 py-3 text-[15px] outline-none transition placeholder:text-ink/35 focus:border-brand focus:ring-4 focus:ring-brand/15"
                  placeholder={c.loginPlaceholder}
                />
              </div>

              <div>
                <label htmlFor="password" className="mb-1.5 block text-sm font-medium">
                  {c.password}
                </label>
                <div className="relative">
                  <input
                    id="password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    className="w-full rounded-xl border border-line bg-white px-4 py-3 pr-24 text-[15px] outline-none transition placeholder:text-ink/35 focus:border-brand focus:ring-4 focus:ring-brand/15"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute inset-y-0 right-2 my-1.5 rounded-lg px-3 text-xs font-semibold text-brand hover:bg-brand/10"
                    aria-label={showPassword ? c.hide : c.show}
                  >
                    {showPassword ? c.hide : c.show}
                  </button>
                </div>
              </div>

              {error && (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy || !username.trim() || !password}
                className="w-full rounded-xl bg-brand px-4 py-3 text-[15px] font-semibold text-white shadow-sm transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? c.busy : c.submit}
              </button>
            </form>

            <p className="mt-6 text-sm text-ink/60">{c.forgot}</p>
          </div>
        </main>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-panel" />}>
      <LoginPageInner />
    </Suspense>
  );
}
