import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import { UnsubscribePage, unsubscribeTokenFromHash } from './components/email/UnsubscribePage.tsx'
import './styles/index.css'

const isUnsubscribe = window.location.hash.startsWith('#unsubscribe=')
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isUnsubscribe
      ? <UnsubscribePage token={unsubscribeTokenFromHash(window.location.hash)} endpoint={supabaseUrl ? `${supabaseUrl}/functions/v1/rev-email-unsubscribe` : undefined} apiKey={import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined} />
      : <App />}
  </React.StrictMode>,
)
