import React, { useEffect, useRef, useState } from "react";

// Das Google-Skript laedt asynchron und kann nach der App fertig werden: so lange warten
export default function GoogleLoginButton({ clientId, onLogin, autoPrompt = true }) {
  const buttonRef = useRef(null);
  const [isLate, setIsLate] = useState(false);

  useEffect(() => {
    if (!clientId) {
      console.warn("Kein clientId fuer GoogleLoginButton gesetzt.");
      return;
    }

    function show() {
      const google = window.google?.accounts?.id;
      if (!google || !buttonRef.current) return false;
      google.initialize({
        client_id: clientId,
        callback: (response) => {
          if (response.credential) onLogin(response.credential);
        },
      });
      buttonRef.current.innerHTML = "";
      google.renderButton(buttonRef.current, {
        theme: "outline",
        size: "large",
        shape: "rectangular",
        text: "continue_with",
      });
      if (autoPrompt) google.prompt();
      setIsLate(false);
      return true;
    }

    if (show()) return;
    const poll = setInterval(() => { if (show()) clearInterval(poll); }, 200);
    const late = setTimeout(() => setIsLate(!window.google?.accounts?.id), 8000);
    return () => {
      clearInterval(poll);
      clearTimeout(late);
    };
  }, [clientId, onLogin, autoPrompt]);

  return (
    <>
      <div id="google-login-button" ref={buttonRef} />
      {isLate ? (
        <p className="notice is-error" role="alert">
          Die Google-Anmeldung lädt nicht. Prüfe die Verbindung oder einen Werbeblocker und lade die Seite neu.
        </p>
      ) : null}
    </>
  );
}
