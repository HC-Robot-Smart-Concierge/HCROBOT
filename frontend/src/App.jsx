import React from 'react';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { NotificationProvider } from './context/NotificationContext';
import { SystemSettingsProvider } from './context/SystemSettingsContext';
import { AppDialogProvider } from './context/AppDialogContext';
import { AppRoutes } from './routes/AppRoutes';

export function App() {
  return (
    <BrowserRouter>
      <SystemSettingsProvider>
        <AuthProvider>
          <NotificationProvider>
            <AppDialogProvider>
              <AppRoutes />
            </AppDialogProvider>
          </NotificationProvider>
        </AuthProvider>
      </SystemSettingsProvider>
    </BrowserRouter>
  );
}

export default App;
