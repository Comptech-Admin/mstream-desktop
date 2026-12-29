import { useState } from "react";
import * as api from "../api";

interface Props {
  session: api.Session;
  onSessionUpdated: (session: api.Session) => void;
}

/** Shown when the account can see no music folders. An admin can link the account to all folders. */
export default function LibraryAccess({ session, onSessionUpdated }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (session.vpaths.length > 0) return null;

  const grant = async () => {
    setBusy(true);
    setError(null);
    try {
      onSessionUpdated(await api.grantAllLibraries());
    } catch (err) {
      setError(api.errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="msg warn library-access">
      <p>This account cannot see any music folders on the server.</p>
      {session.admin ? (
        <>
          <p>The folders are on the server, but this admin account is not linked to them.</p>
          <button type="button" onClick={() => void grant()} disabled={busy}>
            {busy ? "Linking folders…" : "Give this account access to all folders"}
          </button>
        </>
      ) : (
        <p>
          Ask the server admin to turn on folder access for this account in the mStream server admin
          (Users).
        </p>
      )}
      {error && <div className="msg bad">{error}</div>}
    </div>
  );
}
