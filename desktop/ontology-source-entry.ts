import {serveOntology} from '../src/ontology/mcp.js';
import {dataRoot} from '../src/service/config.js';

// The packaged source process has no administrative CLI and only accepts a
// source-specific credential provisioned by the owner.
void serveOntology(dataRoot(),true).catch(()=>{
  process.stderr.write('ontology_source_unavailable\n');
  process.exitCode=1;
});
