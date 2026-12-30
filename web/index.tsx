import { createRoot } from "react-dom/client";
import { Session } from "../extras/client";
import Explorer from "./Explorer";
import "./base.css";
import "./graph.css";

createRoot(document.getElementById("root")!).render(
  <Session>{session => <Explorer session={session} />}</Session>
);
