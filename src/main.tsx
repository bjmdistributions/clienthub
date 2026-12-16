import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import UpdateGate from "./components/UpdateGate";
import { installSearchSelect } from "./lib/searchSelect";
import "./index.css";

// R-815: every dropdown with more than eight choices opens as a list you can type into.
installSearchSelect();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <UpdateGate>
        <App />
      </UpdateGate>
    </ErrorBoundary>
  </React.StrictMode>
);
