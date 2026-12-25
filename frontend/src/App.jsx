import { Routes, Route, Navigate } from "react-router-dom";
import AuthLayout from "./components/AuthLayout.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import DashboardLayout from "./components/dashboard/DashboardLayout.jsx";
import { DataProvider } from "./context/DataContext.jsx";
import SignIn from "./pages/SignIn.jsx";
import Register from "./pages/Register.jsx";
import ResetPassword from "./pages/ResetPassword.jsx";
import Overview from "./pages/dashboard/Overview.jsx";
import Alerts from "./pages/dashboard/Alerts.jsx";
import Medicines from "./pages/dashboard/Medicines.jsx";
import Location from "./pages/dashboard/Location.jsx";
import Analytics from "./pages/dashboard/Analytics.jsx";
import Settings from "./pages/dashboard/Settings.jsx";
import Companion from "./pages/Companion.jsx";
import People from "./pages/dashboard/People.jsx";
import Plan from "./pages/dashboard/Plan.jsx";

export default function App() {
  return (
    <Routes>
      <Route element={<AuthLayout />}>
        <Route path="/login" element={<SignIn />} />
        <Route path="/register" element={<Register />} />
        <Route path="/reset-password" element={<ResetPassword />} />
      </Route>

      <Route
        path="/dashboard"
        element={
          <ProtectedRoute>
            <DataProvider>
              <DashboardLayout />
            </DataProvider>
          </ProtectedRoute>
        }
      >
        <Route index element={<Overview />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="medicines" element={<Medicines />} />
        <Route path="plan" element={<Plan />} />
        <Route path="people" element={<People />} />
        <Route path="location" element={<Location />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="settings" element={<Settings />} />
      </Route>

      {/* The patient's own screen: paired with a code, no caregiver login */}
      <Route path="/companion" element={<Companion />} />

      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
