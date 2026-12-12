"use client";

import { ArrowLeftIcon, KeyRound } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { AuthIconBadge, AuthShell, AuthTopButton } from "@/components/layout/AuthShell";

const STEPS = [
  <>
    Tell them your <b className="text-white">name</b> and the <b className="text-white">email</b> you sign in with.
  </>,
  <>
    They give you a <b className="text-white">temporary password</b>.
  </>,
  <>Sign in with it, then set your own new password.</>,
];

/** A notice only: passwords are reset by the user's administrator (Users List → Reset password). */
export default function ForgotPasswordPage() {
  const router = useRouter();

  return (
    <AuthShell
      topAction={
        <AuthTopButton onClick={() => router.push("/login")} icon={<ArrowLeftIcon />}>
          Back
        </AuthTopButton>
      }
    >
      <AuthIconBadge>
        <KeyRound />
      </AuthIconBadge>
      <h1 className="mt-4 text-3xl font-bold">Forgot password?</h1>
      <p lang="am" className="mt-1 text-[15px] text-golden-bright">
        የይለፍ ቃልዎን ረሱ?
      </p>

      <div className="mt-6 rounded-xl border border-golden-bright/40 bg-golden-bright/10 p-[18px] text-[15px] leading-relaxed">
        <p className="font-bold">Please contact your administrator to reset your password.</p>
        <p lang="am" className="mt-2 text-[#DCE7EE]">
          የይለፍ ቃልዎን ለመቀየር እባክዎ አስተዳዳሪዎን ያነጋግሩ።
        </p>
      </div>

      <ol className="mt-6 space-y-3.5">
        {STEPS.map((text, i) => (
          <li key={i} className="flex gap-3 text-sm leading-relaxed text-[#DCE7EE]">
            <span aria-hidden className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-golden-bright text-[13px] font-bold text-primary">
              {i + 1}
            </span>
            <span className="pt-0.5">{text}</span>
          </li>
        ))}
      </ol>
    </AuthShell>
  );
}
