import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { assessPassphrase, MIN_PASSPHRASE_LENGTH, passphraseLength } from "../passphrase";
import {
  authDescOverride,
  authMode,
  bumpDbGeneration,
  closeAuthDialog,
  dbInfo,
  markUserActivity,
  onDatabaseSwitched,
  reloadAll,
  setDbInfo,
  setStatus,
} from "../store";
import { tauri } from "../tauri";
import { Icon } from "./Icon";

function basename(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function AuthOverlay() {
  let currentPassRef: HTMLInputElement | undefined;
  let passRef: HTMLInputElement | undefined;

  const [currentPass, setCurrentPass] = createSignal("");
  const [pass, setPass] = createSignal("");
  const [passConfirm, setPassConfirm] = createSignal("");
  const [currentKeyfile, setCurrentKeyfile] = createSignal<string | null>(null);
  const [keyfile, setKeyfile] = createSignal<string | null>(null);
  const [error, setError] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);

  const isCreatingPassphrase = () => authMode() === "encrypt" || authMode() === "change";
  const strength = createMemo(() => assessPassphrase(pass()));

  createEffect(
    () => authMode(),
    (mode) => {
      if (!mode) return;
      setCurrentPass("");
      setPass("");
      setPassConfirm("");
      setCurrentKeyfile(null);
      setKeyfile(null);
      setError("");
      setTimeout(() => {
        if (mode === "change") {
          currentPassRef?.focus();
        } else {
          passRef?.focus();
        }
      }, 0);
    },
  );

  const title = () => {
    switch (authMode()) {
      case "encrypt":
        return "Encrypt database";
      case "change":
        return "Change passphrase";
      case "decrypt":
        return "Decrypt database";
      default:
        return "Unlock database";
    }
  };

  const desc = () => {
    const override = authDescOverride();
    if (override) return override;
    switch (authMode()) {
      case "encrypt":
        return "Set a passphrase to encrypt this database with Argon2id + XChaCha20-Poly1305.";
      case "change":
        return "Enter your current passphrase and choose a new one.";
      case "decrypt":
        return "Enter your passphrase to write this database back as plain SQLite.";
      default:
        return `Enter passphrase for ${dbInfo()?.name ?? "this database"}.`;
    }
  };

  const submitLabel = () => {
    switch (authMode()) {
      case "encrypt":
        return "Encrypt";
      case "change":
        return "Change passphrase";
      case "decrypt":
        return "Decrypt";
      default:
        return "Unlock";
    }
  };

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const mode = authMode();
    if (!mode) return;

    const passphrase = pass();
    if (!passphrase) {
      setError("Enter a passphrase.");
      return;
    }
    if (isCreatingPassphrase() && passphraseLength(passphrase) < MIN_PASSPHRASE_LENGTH) {
      setError(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
      return;
    }
    if (isCreatingPassphrase() && passphrase !== passConfirm()) {
      setError("Passphrases do not match.");
      return;
    }
    const curr = currentPass();
    if (mode === "change" && !curr) {
      setError("Enter your current passphrase.");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      if (mode === "unlock") {
        const info = await tauri.unlockDatabase(passphrase, keyfile());
        markUserActivity();
        setDbInfo(info);
        bumpDbGeneration();
        closeAuthDialog();
        await reloadAll();
        setStatus("Unlocked database");
      } else if (mode === "encrypt") {
        const info = await tauri.encryptDatabase(passphrase, keyfile());
        markUserActivity();
        setDbInfo(info);
        closeAuthDialog();
        setStatus("Database encrypted");
      } else if (mode === "change") {
        const info = await tauri.changePassphrase(curr, passphrase, currentKeyfile(), keyfile());
        markUserActivity();
        setDbInfo(info);
        closeAuthDialog();
        setStatus("Passphrase updated");
      } else if (mode === "decrypt") {
        const info = await tauri.decryptDatabase(passphrase, keyfile());
        setDbInfo(info);
        bumpDbGeneration();
        closeAuthDialog();
        await reloadAll();
        setStatus("Database decrypted");
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePickKeyfile = async (setter: (path: string | null) => void) => {
    try {
      const picked = await tauri.pickKeyfile();
      if (picked) setter(picked);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleGenerateKeyfile = async () => {
    try {
      const generated = await tauri.generateKeyfile();
      if (generated) setKeyfile(generated);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div
      id="auth-overlay"
      class="auth-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-title"
    >
      <form id="auth-form" class="auth-card" onSubmit={handleSubmit}>
        <div class="auth-emblem" aria-hidden="true">
          <Icon id="ic-lock" class="ico ico-lg" />
        </div>
        <h2 id="auth-title" class="auth-title">
          {title()}
        </h2>
        <p id="auth-desc" class="auth-desc">
          {desc()}
        </p>

        <div
          id="auth-current-pass-wrap"
          class={["field-group", { hidden: authMode() !== "change" }]}
        >
          <label class="field-label" for="auth-current-pass">
            CURRENT PASSPHRASE
          </label>
          <input
            ref={currentPassRef}
            id="auth-current-pass"
            class="field-input"
            type="password"
            autocomplete="current-password"
            value={currentPass()}
            onInput={(e) => setCurrentPass(e.currentTarget.value)}
          />
        </div>

        <div class="field-group">
          <label id="auth-pass-label" class="field-label" for="auth-pass">
            {authMode() === "change" ? "NEW PASSPHRASE" : "PASSPHRASE"}
          </label>
          <input
            ref={passRef}
            id="auth-pass"
            class="field-input"
            type="password"
            autocomplete={isCreatingPassphrase() ? "new-password" : "current-password"}
            required
            value={pass()}
            onInput={(e) => setPass(e.currentTarget.value)}
          />
          <Show when={isCreatingPassphrase()}>
            <div id="auth-pass-strength" class="auth-strength">
              <div class="auth-strength-track" aria-hidden="true">
                <div
                  class={`auth-strength-fill is-${strength().level}`}
                  style={{ width: `${(strength().score / 4) * 100}%` }}
                />
              </div>
              <span class={`auth-strength-text is-${strength().level}`}>
                {strength().label} · {strength().hint}
              </span>
            </div>
          </Show>
        </div>

        <div
          id="auth-pass-confirm-wrap"
          class={["field-group", { hidden: authMode() !== "encrypt" && authMode() !== "change" }]}
        >
          <label class="field-label" for="auth-pass-confirm">
            CONFIRM PASSPHRASE
          </label>
          <input
            id="auth-pass-confirm"
            class="field-input"
            type="password"
            autocomplete="new-password"
            value={passConfirm()}
            onInput={(e) => setPassConfirm(e.currentTarget.value)}
          />
        </div>

        <Show when={authMode() === "change"}>
          <div class="field-group">
            <span class="field-label">CURRENT KEYFILE (OPTIONAL)</span>
            <div class="auth-keyfile-row">
              <span class="auth-keyfile-name" title={currentKeyfile() ?? undefined}>
                {(() => {
                  const kf = currentKeyfile();
                  return kf ? basename(kf) : "None selected";
                })()}
              </span>
              <button
                id="btn-auth-pick-current-keyfile"
                class="btn btn-ghost auth-keyfile-btn"
                type="button"
                aria-label="Choose current keyfile"
                onClick={() => void handlePickKeyfile(setCurrentKeyfile)}
              >
                Choose…
              </button>
              <Show when={currentKeyfile()}>
                <button
                  id="btn-auth-clear-current-keyfile"
                  class="btn-link auth-keyfile-btn"
                  type="button"
                  aria-label="Clear current keyfile"
                  onClick={() => setCurrentKeyfile(null)}
                >
                  Clear
                </button>
              </Show>
            </div>
          </div>
        </Show>

        <div class="field-group">
          <span class="field-label">
            {authMode() === "change" ? "NEW KEYFILE (OPTIONAL)" : "KEYFILE (OPTIONAL)"}
          </span>
          <div class="auth-keyfile-row">
            <span class="auth-keyfile-name" title={keyfile() ?? undefined}>
              {(() => {
                const kf = keyfile();
                return kf ? basename(kf) : "None selected";
              })()}
            </span>
            <button
              id="btn-auth-pick-keyfile"
              class="btn btn-ghost auth-keyfile-btn"
              type="button"
              aria-label={authMode() === "change" ? "Choose new keyfile" : "Choose keyfile"}
              onClick={() => void handlePickKeyfile(setKeyfile)}
            >
              Choose…
            </button>
            <Show when={isCreatingPassphrase()}>
              <button
                id="btn-auth-generate-keyfile"
                class="btn btn-ghost auth-keyfile-btn"
                type="button"
                aria-label={authMode() === "change" ? "Generate new keyfile" : "Generate keyfile"}
                onClick={() => void handleGenerateKeyfile()}
              >
                Generate…
              </button>
            </Show>
            <Show when={keyfile()}>
              <button
                id="btn-auth-clear-keyfile"
                class="btn-link auth-keyfile-btn"
                type="button"
                aria-label={authMode() === "change" ? "Clear new keyfile" : "Clear keyfile"}
                onClick={() => setKeyfile(null)}
              >
                Clear
              </button>
            </Show>
          </div>
        </div>

        <div id="auth-error" class={["field-error", { hidden: !error() }]} role="alert">
          {error()}
        </div>

        <div class="auth-actions">
          <button
            id="btn-auth-open-other"
            class={["btn-link", { hidden: authMode() !== "unlock" }]}
            type="button"
            onClick={async () => {
              try {
                const info = await tauri.pickAndOpenDatabase();
                if (info) await onDatabaseSwitched(info, "Opened");
              } catch (err) {
                setError(String(err));
              }
            }}
          >
            Open another DB…
          </button>
          <button
            id="btn-auth-cancel"
            class={["btn btn-ghost", { hidden: authMode() === "unlock" }]}
            type="button"
            onClick={closeAuthDialog}
          >
            Cancel
          </button>
          <button
            id="btn-auth-submit"
            class="btn btn-primary"
            type="submit"
            disabled={submitting()}
          >
            {submitLabel()}
          </button>
        </div>
      </form>
    </div>
  );
}
