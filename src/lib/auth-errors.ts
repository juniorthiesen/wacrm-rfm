/**
 * Maps raw Supabase Auth errors (English, technical) to a message in the
 * user's language that names the problem AND the next step.
 *
 * Unknown errors never leak the raw English message in PT-BR: the user
 * gets a generic, actionable fallback instead. The original error is
 * still available to callers for console logging.
 */

export type AuthErrorLocale = "pt-BR" | "en";

interface Rule {
  match: RegExp;
  pt: string;
  en: string;
}

const RULES: Rule[] = [
  {
    match: /invalid login credentials|invalid email or password/i,
    pt: "E-mail ou senha incorretos. Confira os dois e tente de novo — ou use “Esqueceu a senha?” para redefinir.",
    en: "Incorrect email or password. Check both and try again — or use “Forgot password?” to reset it.",
  },
  {
    match: /email not confirmed|confirm your email/i,
    pt: "Seu e-mail ainda não foi confirmado. Abra a caixa de entrada (e o spam) e clique no link de confirmação.",
    en: "Your email is not confirmed yet. Check your inbox (and spam) and click the confirmation link.",
  },
  {
    match: /user already registered|already been registered|already exists/i,
    pt: "Este e-mail já tem conta. Volte para o login ou redefina a senha em “Esqueceu a senha?”.",
    en: "This email already has an account. Go back to sign in or reset the password via “Forgot password?”.",
  },
  {
    match: /password should be at least|password.*too short|weak password/i,
    pt: "Senha muito curta ou fraca. Use pelo menos 6 caracteres, misturando letras e números.",
    en: "Password too short or weak. Use at least 6 characters, mixing letters and numbers.",
  },
  {
    match: /same password|different from the old/i,
    pt: "A nova senha precisa ser diferente da atual. Escolha outra senha.",
    en: "The new password must differ from the current one. Pick a different password.",
  },
  {
    match: /rate limit|too many requests|too many attempts/i,
    pt: "Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.",
    en: "Too many attempts in a short time. Wait a few minutes and try again.",
  },
  {
    match: /invalid email|unable to validate email|email address.*invalid/i,
    pt: "E-mail inválido. Confira se digitou o endereço completo, ex.: voce@empresa.com.br.",
    en: "Invalid email. Check the full address, e.g. you@company.com.",
  },
  {
    match: /token.*expired|otp.*expired|link.*expired|expired.*token/i,
    pt: "Este link expirou. Peça um novo em “Esqueceu a senha?” e use o e-mail mais recente.",
    en: "This link expired. Request a new one via “Forgot password?” and use the most recent email.",
  },
  {
    match: /signups not allowed|signup.*disabled/i,
    pt: "Cadastro novo está desativado neste momento. Se você já tem conta, entre pelo login.",
    en: "New sign-ups are disabled right now. If you already have an account, sign in instead.",
  },
  {
    match: /failed to fetch|network|fetch failed/i,
    pt: "Falha de conexão. Confira sua internet e tente novamente.",
    en: "Connection failed. Check your internet and try again.",
  },
  {
    match: /user not found/i,
    pt: "Não encontramos conta com este e-mail. Confira o endereço ou crie uma conta.",
    en: "No account found for this email. Check the address or create an account.",
  },
];

const FALLBACK = {
  pt: "Algo deu errado ao autenticar. Tente novamente; se persistir, redefina a senha em “Esqueceu a senha?”.",
  en: "Something went wrong while authenticating. Try again; if it persists, reset your password via “Forgot password?”.",
} as const;

/**
 * @param error  Supabase error object, Error, raw message, or nullish.
 * @param locale UI locale; anything starting with "pt" maps to PT-BR.
 */
export function mapAuthError(
  error: unknown,
  locale: string = "pt-BR",
): string {
  const isPt = locale.startsWith("pt");
  const raw =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
        ? String((error as { message: unknown }).message ?? "")
        : error instanceof Error
          ? error.message
          : "";

  for (const rule of RULES) {
    if (rule.match.test(raw)) return isPt ? rule.pt : rule.en;
  }
  return isPt ? FALLBACK.pt : FALLBACK.en;
}
