import { describe, expect, it } from "vitest";
import { mapAuthError } from "./auth-errors";

describe("mapAuthError", () => {
  it("maps invalid credentials to PT with a next step", () => {
    const msg = mapAuthError({ message: "Invalid login credentials" }, "pt-BR");
    expect(msg).toContain("E-mail ou senha incorretos");
    expect(msg).toContain("Esqueceu a senha");
    expect(msg).not.toContain("Invalid login");
  });

  it("defaults to PT-BR", () => {
    expect(mapAuthError("Email not confirmed")).toContain("não foi confirmado");
  });

  it("maps already-registered and rate limit", () => {
    expect(mapAuthError("User already registered", "pt-BR")).toContain("já tem conta");
    expect(mapAuthError("Email rate limit exceeded", "pt-BR")).toContain("Muitas tentativas");
  });

  it("never leaks raw English for unknown errors in PT", () => {
    const msg = mapAuthError({ message: "Database error saving new user" }, "pt-BR");
    expect(msg).not.toContain("Database error");
    expect(msg).toContain("Tente novamente");
  });

  it("keeps English when locale is en", () => {
    expect(mapAuthError("Invalid login credentials", "en")).toContain(
      "Incorrect email or password",
    );
  });

  it("handles nullish input", () => {
    expect(mapAuthError(null, "pt-BR")).toContain("Algo deu errado");
    expect(mapAuthError(undefined, "en")).toContain("Something went wrong");
  });
});
