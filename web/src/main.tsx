import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import Landing from "./landing/Landing";

// No StrictMode: the scroll engine animates the rendered DOM directly and is
// started once per page (it does clean up after itself if remounted).
createRoot(document.getElementById("root")!).render(<Landing />);
