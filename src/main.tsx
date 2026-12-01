import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@sun-typeface/suit/fonts/variable/woff2/SUIT-Variable.css'
import './styles.css'
import { App } from './app.tsx'
import { AskHost, ToastHost } from './ui.tsx'

createRoot(document.getElementById('root')!).render(<StrictMode><ToastHost><AskHost><App /></AskHost></ToastHost></StrictMode>)
