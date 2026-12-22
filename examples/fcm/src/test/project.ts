// The maintainer's Firebase project, which `yarn test:fcm` reaches. Public
// values, as a browser reads them; its service account is a secret.
import type { Project } from './browser.ts'

export const project: Project = {
	config: {
		apiKey: 'AIzaSyD2VLq_iFw8b3EklqheiL2LS-GVj9zXRQQ',
		projectId: 'ultimabase-ci',
		messagingSenderId: '89583232677',
		appId: '1:89583232677:web:66948f9f03c70f2eb78f4c',
	},
	vapidKey:
		'BN6FLdGa2BjYqJ9XHTTxXWoufJp1Cc4kOHiig_ewkes5qiWrOmOs2J-92_2Eq-yfdI6fo_kELASw5FzeQrk25Js',
}
