import { createRoot } from "react-dom/client";
import { App } from "./app";
import { Gate } from "./session";
import "./style.css";

createRoot(document.getElementById("app")!).render(<Gate>{(session, signOut) => <App key={session.revision} session={session} signOut={signOut}/>}</Gate>);
