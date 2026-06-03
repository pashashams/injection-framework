import InjectionGraph from "./InjectionGraph.jsx";
import { AuthProvider } from "./auth/AuthContext.jsx";

export default function App() {
  return (
    <AuthProvider>
      <InjectionGraph />
    </AuthProvider>
  );
}
