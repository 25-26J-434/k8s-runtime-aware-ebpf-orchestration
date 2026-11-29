import { Routes, Route, Navigate } from "react-router-dom";
import { Shell } from "./components/Shell";
import { Landing } from "./pages/Landing";
import { Dashboard } from "./pages/Dashboard";
import { Topology } from "./pages/Topology";
import { Routing } from "./pages/Routing";
import { Scheduling } from "./pages/Scheduling";
import { ScalingRules as Scalings } from "./pages/ScalingRules";
import { Deployments } from "./pages/Deployments";
import { Federation } from "./pages/Federation";
import { HealthMonitoring } from "./pages/HealthMonitoring";
import { Extensions } from "./pages/Extensions";
import "./App.css";
import "./styles/kernel.css";
import "./styles/console.css";
import "./styles/landing.css";

function App() {
  return (
    <Routes>
      <Route
        path="/"
        element={<Landing />}
      />
      <Route element={<Shell />}>
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/routing" element={<Routing />} />
        <Route path="/scaling" element={<Scalings />} />
        <Route path="/health" element={<HealthMonitoring />} />
        <Route path="/extensions" element={<Extensions />} />
        <Route path="/extensions/:name" element={<Extensions />} />
        <Route path="/topology" element={<Topology />} />
        <Route path="/federation" element={<Federation />} />
        <Route path="/scheduling" element={<Scheduling />} />
        <Route path="/deployments" element={<Deployments />} />
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}

export default App;
