"use client";

import { useState, type FormEvent } from "react";
import { Loader2, LogOut, ShieldCheck, X } from "lucide-react";
import { CITIES } from "@/lib/media";
import type { DietPreference } from "@/lib/types";
import { useTwiggy } from "./TwiggyContext";

const DIET_OPTIONS: Array<{ value: DietPreference; label: string }> = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-veg" },
];

const ALLERGEN_CHOICES = [
  "peanut",
  "tree_nut",
  "dairy",
  "gluten",
  "soy",
  "egg",
  "shellfish",
];

export function AuthModal() {
  const {
    user,
    authOpen,
    setAuthOpen,
    signIn,
    signUp,
    signOut,
    updateProfile,
    city,
  } = useTwiggy();

  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [diet, setDiet] = useState<DietPreference>("veg");
  const [selectedCity, setSelectedCity] = useState<string>(city || "Bengaluru");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState("500");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!authOpen) return null;

  const toggleAllergen = (a: string, list: string[], setter: (v: string[]) => void) => {
    setter(list.includes(a) ? list.filter((x) => x !== a) : [...list, a]);
  };

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === "login") {
        await signIn(email.trim(), password);
      } else {
        await signUp({
          name: name.trim(),
          email: email.trim(),
          password,
          city: selectedCity,
          diet,
          allergens,
          budget: Number(budget) || 500,
        });
      }
      setPassword("");
      setAuthOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  };

  if (user) {
    return (
      <ProfileView
        onClose={() => setAuthOpen(false)}
        onSignOut={() => {
          signOut();
          setAuthOpen(false);
        }}
        onSave={async (updates) => {
          setError(null);
          setSubmitting(true);
          try {
            await updateProfile(updates);
            setAuthOpen(false);
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not save profile.");
          } finally {
            setSubmitting(false);
          }
        }}
        error={error}
        submitting={submitting}
      />
    );
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-[#1C1917]/40 backdrop-blur-[2px]"
        onClick={() => setAuthOpen(false)}
        aria-hidden
      />
      <div
        role="dialog"
        aria-label={mode === "login" ? "Sign in to Twiggy" : "Create Twiggy account"}
        className="relative z-10 w-full max-w-md rounded-xl border border-[#E7E2D8] bg-[#FAF9F6] p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-editorial text-2xl font-medium text-[#1C1917]">
              {mode === "login" ? "Sign in" : "Create account"}
            </h2>
            <p className="mt-1 text-xs text-[#78716C]">
              Your dietary preferences and allergens are enforced server-side.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAuthOpen(false)}
            className="rounded-full p-1.5 text-[#78716C] hover:bg-[#F3F0EA] hover:text-[#1C1917]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex gap-2 rounded-lg border border-[#E7E2D8] bg-white p-1 text-xs">
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
            }}
            className={`flex-1 rounded-md py-1.5 font-semibold transition ${
              mode === "login" ? "bg-[#1C1917] text-white" : "text-[#78716C]"
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setError(null);
            }}
            className={`flex-1 rounded-md py-1.5 font-semibold transition ${
              mode === "register" ? "bg-[#1C1917] text-white" : "text-[#78716C]"
            }`}
          >
            Register
          </button>
        </div>

        <form onSubmit={handleAuthSubmit} className="mt-4 space-y-3 text-xs">
          {error && (
            <p className="rounded-lg border border-[#9F1239]/25 bg-[#FEF2F2] p-2.5 text-[#9F1239]">
              {error}
            </p>
          )}

          {mode === "register" && (
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Full name"
              className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
            />
          )}

          <input
            required
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
          />

          <input
            required
            type="password"
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (min 8 characters)"
            className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
          />

          {mode === "register" && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[#78716C]">Diet</span>
                  <select
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as DietPreference)}
                    className="w-full rounded-lg border border-[#E7E2D8] bg-white px-2.5 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
                  >
                    {DIET_OPTIONS.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[#78716C]">City</span>
                  <select
                    value={selectedCity}
                    onChange={(e) => setSelectedCity(e.target.value)}
                    className="w-full rounded-lg border border-[#E7E2D8] bg-white px-2.5 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[#78716C]">Default budget (₹)</span>
                <input
                  type="number"
                  min={1}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
                />
              </label>

              <div>
                <p className="mb-1.5 text-[11px] font-medium text-[#78716C]">Allergens to block</p>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGEN_CHOICES.map((a) => {
                    const active = allergens.includes(a);
                    return (
                      <button
                        key={a}
                        type="button"
                        onClick={() => toggleAllergen(a, allergens, setAllergens)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] capitalize transition ${
                          active
                            ? "border-[#9F1239] bg-[#FEF2F2] font-semibold text-[#9F1239]"
                            : "border-[#E7E2D8] bg-white text-[#57534E]"
                        }`}
                      >
                        {a.replace("_", " ")}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-full bg-[#1C1917] py-2.5 text-xs font-semibold text-white transition hover:bg-[#C84B1F] disabled:opacity-50"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {mode === "login" ? "Sign in" : "Create account"}
          </button>
        </form>
      </div>
    </div>
  );
}

function ProfileView({
  onClose,
  onSignOut,
  onSave,
  error,
  submitting,
}: {
  onClose: () => void;
  onSignOut: () => void;
  onSave: (updates: {
    name: string;
    city: string;
    diet: DietPreference;
    allergens: string[];
    budget: number;
  }) => Promise<void>;
  error: string | null;
  submitting: boolean;
}) {
  const { user } = useTwiggy();
  const [name, setName] = useState(user?.name || "");
  const [diet, setDiet] = useState<DietPreference>(user?.diet || "veg");
  const [city, setCity] = useState(user?.city || "Bengaluru");
  const [allergens, setAllergens] = useState<string[]>(user?.allergens || []);
  const [budget, setBudget] = useState(String(user?.budget || 500));

  const toggleAllergen = (a: string) => {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
    );
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-[#1C1917]/40 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-label="Profile preferences"
        className="relative z-10 w-full max-w-md rounded-xl border border-[#E7E2D8] bg-[#FAF9F6] p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#2E6A4E]">
              <ShieldCheck className="h-3.5 w-3.5" /> Signed in
            </p>
            <h2 className="font-editorial text-2xl font-medium text-[#1C1917]">
              {user?.name}
            </h2>
            <p className="text-xs text-[#78716C]">{user?.email}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1.5 text-[#78716C] hover:bg-[#F3F0EA] hover:text-[#1C1917]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void onSave({
              name: name.trim(),
              city,
              diet,
              allergens,
              budget: Number(budget) || 500,
            });
          }}
          className="mt-4 space-y-3 text-xs"
        >
          {error && (
            <p className="rounded-lg border border-[#9F1239]/25 bg-[#FEF2F2] p-2.5 text-[#9F1239]">
              {error}
            </p>
          )}
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[#78716C]">Name</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#78716C]">Diet</span>
              <select
                value={diet}
                onChange={(e) => setDiet(e.target.value as DietPreference)}
                className="w-full rounded-lg border border-[#E7E2D8] bg-white px-2.5 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
              >
                {DIET_OPTIONS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#78716C]">City</span>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-lg border border-[#E7E2D8] bg-white px-2.5 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[#78716C]">Default budget (₹)</span>
            <input
              type="number"
              min={1}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
            />
          </label>
          <div>
            <p className="mb-1.5 text-[11px] font-medium text-[#78716C]">Blocked allergens</p>
            <div className="flex flex-wrap gap-1.5">
              {ALLERGEN_CHOICES.map((a) => {
                const active = allergens.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    onClick={() => toggleAllergen(a)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] capitalize transition ${
                      active
                        ? "border-[#9F1239] bg-[#FEF2F2] font-semibold text-[#9F1239]"
                        : "border-[#E7E2D8] bg-white text-[#57534E]"
                    }`}
                  >
                    {a.replace("_", " ")}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2 pt-2">
            <button
              type="submit"
              disabled={submitting}
              className="flex flex-1 items-center justify-center gap-2 rounded-full bg-[#1C1917] py-2.5 text-xs font-semibold text-white transition hover:bg-[#C84B1F] disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save preferences
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-white px-4 py-2.5 text-xs font-semibold text-[#57534E] hover:border-[#1C1917] hover:text-[#1C1917]"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
