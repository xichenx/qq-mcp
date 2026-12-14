import { oauthConfig, previewApp } from './oauth.js'

previewApp(oauthConfig(process.env)).listen(Number(process.env.PORT || 8789), '127.0.0.1')
