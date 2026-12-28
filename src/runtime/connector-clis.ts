import {configureBundledYzjCli} from './bundled-yzj-cli.js';
import {ManagedEnterpriseCliRuntime} from './enterprise-cli-runtime.js';

export function configureTailscaleCli(env:NodeJS.ProcessEnv,platform:NodeJS.Platform){
 // AIMP's published SDK probes the macOS app binary. A detached host has
 // no terminal markers, so the app can otherwise return GUI text with exit 0.
 if(platform==='darwin')env.TAILSCALE_BE_CLI='1';
}

export function configureConnectorClis(){
 configureTailscaleCli(process.env,process.platform);
 configureBundledYzjCli();
 new ManagedEnterpriseCliRuntime().configurePath();
}
