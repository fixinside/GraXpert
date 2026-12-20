#engine v8

// GraXpert Panel - PixInsight front end for a locally installed GraXpert 4.x
// (macOS, Windows, Linux).

#feature-id GraXpertPanel : Utilities > GraXpert
#feature-icon GraXpertPanel.svg
#feature-info Sample-free and AI background extraction and AI denoising using a locally installed GraXpert 4 application.

#define TITLE "GraXpert Panel"
#define VERSION "1.2"

CoreApplication.ensureMinimumVersion( 1, 9, 6 );

// PixInsight uses '/' as path separator on every platform, also on Windows.
var PLATFORM = /^mac/i.test( CoreApplication.platform ) ? "macOS" :
               /win/i.test( CoreApplication.platform ) ? "Windows" : "Linux";
var HOME = File.homeDirectory;

// A folder from an environment variable, in PixInsight's '/' form.
function envDir( name, fallback )
{
   let v = System.getEnvironmentVariable( name );
   return v ? File.windowsPathToUnix( String( v ) ).replace( /\/+$/, "" ) : fallback;
}
var LOCALAPPDATA = envDir( "LOCALAPPDATA", HOME + "/AppData/Local" );

// Usual install locations; the first existing one is the default.
var GX_CANDIDATES = {
   macOS:   [ "/Applications/GraXpert.app/Contents/MacOS/GraXpert",
              HOME + "/Applications/GraXpert.app/Contents/MacOS/GraXpert" ],
   Windows: [ envDir( "ProgramFiles", "C:/Program Files" ) + "/GraXpert/GraXpert.exe",
              LOCALAPPDATA + "/Programs/GraXpert/GraXpert.exe" ],
   Linux:   [ "/opt/GraXpert/GraXpert-linux",
              HOME + "/GraXpert/GraXpert-linux",
              HOME + "/.local/bin/GraXpert-linux",
              "/usr/local/bin/graxpert",
              "/usr/bin/graxpert" ]
}[PLATFORM];
var GX_DEFAULT_EXE = GX_CANDIDATES.find( f => File.exists( f ) ) || GX_CANDIDATES[0];

// GraXpert keeps its models in appdirs.user_data_dir( "GraXpert" ).
var GX_MODELS = {
   macOS:   HOME + "/Library/Application Support/GraXpert/",
   Windows: LOCALAPPDATA + "/GraXpert/GraXpert/",
   Linux:   envDir( "XDG_DATA_HOME", HOME + "/.local/share" ) + "/GraXpert/"
}[PLATFORM];
var GX_EXCHANGE = HOME + "/GraXpertPanel";
var GX_SETTINGS = "GraXpertPanel/";
var BGE_MODELS = "bge-ai-models", DENOISE_MODELS = "denoise-ai-models";
var DOWNSAMPLES = [ 1, 2, 4, 8 ];
var LATEST = "Latest";

// ----------------------------------------------------------------------------
// Logging. With 'Show logs' the script traces its steps to the console. After
// an unexpected error a short environment report is always printed, so that
// testers only need to copy the console text.

var LOG = { verbose: false, reported: false, t0: Date.now() };

// Errors caused by how the panel is used: no environment report.
class UsageError extends Error {}

function raw( s )
{
   return "<raw>" + String( s ).replace( /<\/raw>/gi, "</ raw>" ) + "</raw>";
}

function debug( s )
{
   if ( !LOG.verbose )
      return;
   let t = ( ( Date.now() - LOG.t0 ) / 1000 ).toFixed( 2 );
   console.writeln( raw( "[" + t + "s] " + s ) );
   console.flush();
}

function quoteArgs( args )
{
   return args.map( a => /[\s"]/.test( a ) || a == "" ? '"' + a + '"' : a ).join( " " );
}

function fileState( path )
{
   let p = String( path ).replace( /\/+$/, "" );
   return p + ( File.exists( p ) ? "  [file, " + new FileInfo( p ).size + " bytes]" :
                File.directoryExists( p ) ? "  [folder]" : "  [missing]" );
}

function piVersion()
{
   return typeof CoreApplication.versionMajor == "number" ?
      [ CoreApplication.versionMajor, CoreApplication.versionMinor, CoreApplication.versionRelease ].join( "." ) +
      "-" + CoreApplication.versionRevision : "unknown";
}

function reportEnvironment()
{
   LOG.reported = true;
   let custom = customExecutable();
   let lines = [
      TITLE + " " + VERSION + " diagnostics:",
      "PixInsight " + piVersion() + ", platform '" + CoreApplication.platform + "' (" + PLATFORM + ")",
      "Home: " + fileState( HOME ),
      "Temp: " + fileState( File.systemTempDirectory ) ];
   if ( PLATFORM == "Windows" )
      lines.push( "LOCALAPPDATA: " + fileState( LOCALAPPDATA ) );
   for ( let c of GX_CANDIDATES )
      lines.push( "Default location: " + fileState( c ) );
   lines.push( "Custom path: " + ( custom ? fileState( custom ) : "none" ),
               "Models: " + fileState( GX_MODELS ),
               "  " + BGE_MODELS + ": " + ( installedModels( BGE_MODELS ).join( ", " ) || "none" ),
               "  " + DENOISE_MODELS + ": " + ( installedModels( DENOISE_MODELS ).join( ", " ) || "none" ) );
   lines.push( "GraXpert log: " + fileState( GX_LOGFILE ) );
   lines.push( "Exchange folder: " + fileState( GX_EXCHANGE ) );
   console.writeln( raw( lines.join( "\n   " ) ) );
}

// Called at the start of every user action.
function beginAction( p )
{
   LOG.verbose = p.showLogs;
   if ( LOG.verbose && !LOG.reported )
      reportEnvironment();
}

function reportError( e )
{
   console.criticalln( TITLE + ": " + e.message );
   if ( e instanceof AbortError || e instanceof UsageError )
      return;
   if ( LOG.verbose && e.stack )
      console.writeln( raw( e.stack ) );
   if ( !LOG.reported )
   {
      reportEnvironment();
      console.writeln( "Enable 'Show logs' and repeat the action for a detailed trace." );
   }
}

// ----------------------------------------------------------------------------
// Parameters. Numbers: [default, min, max, decimals]

var NUMBERS = {
   scale:       [ 5.0, 1, 10, 1 ],
   smoothness:  [ 1.0, 0, 3, 1 ],
   threshold:   [ 0.05, 0, 0.5, 2 ],
   amount:      [ 0.5, 0, 1, 2 ],
   degree:      [ 1, 1, 6, 0 ],
   downsample:  [ 4, 1, 8, 0 ],
   aiSmoothing: [ 0.5, 0, 1, 1 ],
   strength:    [ 0.9, 0, 1, 2 ],
   batchSize:   [ 4, 1, 32, 0 ]
};
var FLAGS = {
   sampleFree: true, aiExtraction: false, denoise: false,
   protect: true, simplified: true,
   division: false, showBackground: true, replaceImage: true,
   showLogs: false, disableGPU: false
};
var MODELS = { bgeModel: LATEST, denoiseModel: LATEST };

function nearestDownsample( v )
{
   return DOWNSAMPLES.reduce( ( a, b ) => Math.abs( b - v ) < Math.abs( a - v ) ? b : a );
}

// Builds a complete, valid parameter set from untrusted values (icons, settings).
function sanitize( src )
{
   let p = {};
   for ( let k in NUMBERS )
   {
      let [ def, lo, hi, digits ] = NUMBERS[k];
      let v = ( k in src ) ? Number( src[k] ) : def;
      if ( !isFinite( v ) )
         v = def;
      v = Math.min( hi, Math.max( lo, v ) );
      p[k] = digits == 0 ? Math.round( v ) : v;
   }
   p.downsample = nearestDownsample( p.downsample );
   for ( let k in FLAGS )
      p[k] = ( k in src ) ? String( src[k] ) == "true" : FLAGS[k];
   for ( let k in MODELS )
      p[k] = /^\d+\.\d+\.\d+$/.test( String( src[k] ) ) ? String( src[k] ) : MODELS[k];
   if ( p.sampleFree )
      p.aiExtraction = false;
   return p;
}

function parametersFromInstance()
{
   let src = {};
   for ( let k of Object.keys( NUMBERS ).concat( Object.keys( FLAGS ), Object.keys( MODELS ) ) )
      if ( Parameters.has( k ) )
         src[k] = Parameters.getString( k );
   return sanitize( src );
}

function parametersToInstance( p )
{
   Parameters.clear();
   for ( let k in p )
      Parameters.set( k, p[k] );
}

function loadSettings()
{
   let s = Settings.read( GX_SETTINGS + "parameters", DataType.String );
   try
   {
      return sanitize( Settings.lastReadOK && s ? JSON.parse( s ) : {} );
   }
   catch ( e )
   {
      console.warningln( TITLE + ": stored settings are unreadable, using defaults." );
      return sanitize( {} );
   }
}

function saveSettings( p )
{
   Settings.write( GX_SETTINGS + "parameters", DataType.String, JSON.stringify( p ) );
}

function customExecutable()
{
   let s = Settings.read( GX_SETTINGS + "executable", DataType.String );
   return Settings.lastReadOK && s ? String( s ) : "";
}

function isGraXpertPath( path )
{
   return /(^|[\/\\])graxpert[^\/\\]*$/i.test( path );
}

function executable()
{
   let custom = customExecutable();
   let exe = custom || GX_DEFAULT_EXE;
   debug( "GraXpert (" + ( custom ? "custom path" : "default location" ) + "): " + fileState( exe ) );
   if ( !isGraXpertPath( exe ) || !File.exists( exe ) )
      throw new Error( "GraXpert not found: " + exe + ". Use 'Custom app. path' to select the GraXpert application." );
   return exe;
}

// On Linux the PixInsight launcher sets library and Qt variables that break
// other programs, so they are removed for GraXpert.
var LINUX_CLEAN_ENV = [ "LD_LIBRARY_PATH", "LC_ALL", "QT_PLUGIN_PATH", "QT_QPA_PLATFORM_PLUGIN_PATH",
                        "QT_QPA_PLATFORMTHEME", "QT_QPA_GENERIC_PLUGINS", "QT_AUTO_SCREEN_SCALE_FACTOR",
                        "QT_ENABLE_HIGHDPI_SCALING", "QT_SCALE_FACTOR", "QT_SCREEN_SCALE_FACTORS",
                        "QT_LOGGING_RULES", "QTWEBENGINEPROCESS_PATH" ];

function command( exe, args )
{
   if ( PLATFORM != "Linux" )
      return { program: exe, args: args };
   let a = [];
   for ( let name of LINUX_CLEAN_ENV )
      a.push( "-u", name );
   return { program: "/usr/bin/env", args: a.concat( [ exe ], args ) };
}

// ----------------------------------------------------------------------------
// GraXpert command line

class AbortError extends Error
{
   constructor()
   {
      super( "Aborted by user." );
   }
}

// GraXpert writes its log to appdirs.user_log_dir( "GraXpert" ), rotated at 1 MB.
var GX_LOGFILE = {
   macOS:   HOME + "/Library/Logs/GraXpert/graxpert.log",
   Windows: LOCALAPPDATA + "/GraXpert/GraXpert/Logs/graxpert.log",
   Linux:   envDir( "XDG_CACHE_HOME", HOME + "/.cache" ) + "/GraXpert/log/graxpert.log"
}[PLATFORM];

// Returns the text appended to a log file since the previous call.
class LogTail
{
   constructor( path )
   {
      this.path = path;
      this.size = -1;
      this.length = 0;
      this.read(); // existing content is skipped
   }

   read()
   {
      let size = File.exists( this.path ) ? new FileInfo( this.path ).size : 0;
      if ( size == this.size )
         return "";
      let text = "";
      if ( size > 0 )
      {
         let f = new File;
         try
         {
            f.openForReading( this.path );
            text = f.read( DataType.ByteArray, size ).toString();
            f.close();
         }
         catch ( e )
         {
            return ""; // locked or being rotated: try again later
         }
      }
      this.size = size;
      if ( text.length < this.length )
         this.length = 0; // rotated
      let added = text.substring( this.length );
      this.length = text.length;
      return added;
   }
}

function runProcess( exe, args, showLogs )
{
   let log = "";
   let P = new ExternalProcess;
   let sink = s => {
      log += s;
      if ( showLogs && s.length > 0 )
         console.write( "<raw>" + s + "</raw>" );
   };
   // PixInsight merges stderr into stdout.
   let gotStdout = false;
   P.onStandardOutputDataAvailable = () => {
      let s = P.stdout.toString();
      gotStdout = gotStdout || s.length > 0;
      sink( s );
   };
   // The Windows build is a windowed program whose output may not reach
   // PixInsight; its log file is read instead, as long as stdout stays empty.
   let tail = PLATFORM == "Windows" ? new LogTail( GX_LOGFILE ) : null;
   let tailChars = 0;
   let readTail = () => {
      let s = tail ? tail.read() : "";
      tailChars += s.length;
      if ( s.length > 0 && !gotStdout )
         sink( s );
   };
   let c = command( exe, args );
   let t0 = Date.now();
   debug( "Start: " + quoteArgs( [ c.program ].concat( c.args ) ) );
   P.start( c.program, c.args );
   if ( !P.waitForStarted( 30000 ) )
      throw new Error( "Cannot start " + exe );
   console.abortEnabled = true;
   try
   {
      for ( let tick = 0; P.isRunning; ++tick )
      {
         P.waitForFinished( 200 );
         CoreApplication.processEvents();
         // The log file is read once a second, and always before an abort.
         if ( tick % 5 == 0 || console.abortRequested )
            readTail();
         // Killing GraXpert during a model download leaves a broken model folder.
         let downloading = log.lastIndexOf( "not found locally, downloading" ) > log.lastIndexOf( "download successful" );
         if ( downloading && console.abortRequested && tick % 25 == 0 )
            debug( "Abort postponed: GraXpert is downloading a model." );
         if ( !downloading && console.abortRequested )
         {
            debug( "Abort requested, stopping GraXpert." );
            P.kill();
            P.waitForFinished( 3000 );
            throw new AbortError;
         }
      }
      P.onStandardOutputDataAvailable();
      readTail();
   }
   finally
   {
      console.abortEnabled = false;
   }
   let normal = P.exitStatus == ProcessExitStatus.Normal;
   debug( "Finished after " + ( ( Date.now() - t0 ) / 1000 ).toFixed( 1 ) + " s: " +
          ( normal ? "exit code " + P.exitCode : "crashed" ) +
          ", stdout " + ( gotStdout ? "received" : "empty" ) +
          ( tail ? ", " + tailChars + " characters from the log file" : "" ) );
   return { ok: normal && P.exitCode == 0, code: P.exitCode, log: log };
}

var checkedExecutables = {};
function checkVersion( exe )
{
   if ( checkedExecutables[exe] )
      return;
   let out = runProcess( exe, [ "-v" ], false ).log;
   let m = out.match( /GraXpert version:\s*((\d+)\.\d+\.\d+)/ );
   debug( m ? "GraXpert version " + m[1] : "Version output: '" + out.trim().substring( 0, 300 ) + "'" );
   // The Windows build is a windowed program whose output may not reach
   // PixInsight, so a missing version is only a warning.
   if ( !m )
      console.warningln( TITLE + ": cannot determine the GraXpert version, assuming 4.0.0 or newer." );
   else if ( Number( m[2] ) < 4 )
      throw new Error( "GraXpert 4.0.0 or newer is required, found " + m[1] + "." );
   checkedExecutables[exe] = true;
}

function installedModels( kind )
{
   let list = [];
   let ff = new FileFind;
   if ( ff.begin( GX_MODELS + kind + "/*" ) )
      do
         if ( ff.isDirectory && /^\d+\.\d+\.\d+$/.test( ff.name ) &&
              File.exists( GX_MODELS + kind + "/" + ff.name + "/model.onnx" ) )
            list.push( ff.name );
      while ( ff.next() );
   return list.sort( ( a, b ) => b.localeCompare( a, undefined, { numeric: true } ) );
}

// "Latest" is the newest installed model, so nothing is downloaded silently.
// An empty result lets GraXpert download the newest one, after confirmation.
function resolveModel( kind, wanted, interactive )
{
   let local = installedModels( kind );
   debug( kind + ": wanted " + wanted + ", installed in " + GX_MODELS + kind + ": " + ( local.join( ", " ) || "none" ) );
   if ( wanted == LATEST && local.length > 0 )
      return local[0];
   if ( local.indexOf( wanted ) >= 0 )
      return wanted;
   let what = ( kind == BGE_MODELS ? "background extraction" : "denoising" ) + " model" + ( wanted == LATEST ? "" : " " + wanted );
   if ( !interactive )
      throw new Error( "The AI " + what + " is not installed. Run the panel once to download it." );
   if ( new MessageBox( "The AI " + what + " is not installed. Let GraXpert download it now?",
                        TITLE, StdIcon.Question, StdButton.Yes, StdButton.No ).execute() != StdButton.Yes )
      throw new AbortError;
   return wanted == LATEST ? "" : wanted;
}

function backgroundArgs( p, model )
{
   let a = [ "-cli", "-cmd", "background-extraction" ];
   if ( p.sampleFree )
      a.push( "-interpolation", "sample_free",
              "-sample_free_scale", p.scale.toFixed( 3 ),
              "-sample_free_smoothness", p.smoothness.toFixed( 3 ),
              "-sample_free_protect", String( p.protect ),
              "-sample_free_protect_threshold", p.threshold.toFixed( 4 ),
              "-sample_free_protect_amount", p.amount.toFixed( 3 ),
              "-sample_free_simplified", String( p.simplified ),
              "-sample_free_degree", String( p.degree ),
              "-sample_free_downsample", String( p.downsample ) );
   else
   {
      a.push( "-interpolation", "AI", "-smoothing", p.aiSmoothing.toFixed( 3 ) );
      if ( model )
         a.push( "-ai_version", model );
   }
   a.push( "-correction", p.division ? "Division" : "Subtraction" );
   if ( p.showBackground )
      a.push( "-bg" );
   return a;
}

function denoiseArgs( p, model, strength )
{
   let a = [ "-cli", "-cmd", "denoising", "-strength", strength.toFixed( 3 ), "-batch_size", String( p.batchSize ) ];
   if ( model )
      a.push( "-ai_version", model );
   return a;
}

function runGraXpert( p, args, input, output, usesAI )
{
   let exe = executable();
   checkVersion( exe );
   let attempt = gpu => {
      let all = args.concat( [ "-gpu", String( gpu ), "-output", output, input ] );
      let r = runProcess( exe, all, p.showLogs );
      r.written = File.exists( output + ".xisf" );
      debug( "Result: " + fileState( output + ".xisf" ) );
      if ( r.ok && !r.written )
         console.warningln( TITLE + ": GraXpert ended normally but wrote no result: " + output + ".xisf" );
      r.ok = r.ok && r.written;
      return r;
   };
   let r = attempt( !p.disableGPU );
   if ( !r.ok && usesAI && !p.disableGPU )
   {
      console.warningln( TITLE + ": GraXpert failed with GPU acceleration, retrying on the CPU." );
      r = attempt( false );
   }
   if ( !r.ok )
   {
      if ( r.log.trim().length == 0 )
         console.warningln( TITLE + ": GraXpert produced no output. Its log file: " + fileState( GX_LOGFILE ) );
      else if ( !p.showLogs )
         console.writeln( raw( r.log ) );
      throw new Error( "GraXpert failed (exit code " + r.code + "). See the console for details." );
   }
}

// ----------------------------------------------------------------------------
// Images

function writeXisf( image, path )
{
   let f = new FileFormatInstance( new FileFormat( ".xisf", false, true ) );
   if ( !f.create( path ) )
      throw new Error( "Cannot create " + path );
   try
   {
      let d = new ImageDescription;
      d.bitsPerSample = 32;
      d.ieeefpSampleFormat = true;
      f.setOptions( d );
      if ( !f.writeImage( image ) )
         throw new Error( "Cannot write " + path );
   }
   finally
   {
      f.close();
   }
   debug( "Wrote " + image.width + "x" + image.height + "x" + image.numberOfChannels + ": " + fileState( path ) );
}

function readXisf( path )
{
   let f = new FileFormatInstance( new FileFormat( ".xisf", true, false ) );
   let d = f.open( path, "verbosity 0" );
   if ( !d || d.length < 1 )
      throw new Error( "Cannot open " + path );
   try
   {
      let image = new Image( 1, 1, 1, ColorSpace.Gray, 32, PixelSampleType.Float );
      if ( !f.readImage( image ) )
         throw new Error( "Cannot read " + path );
      debug( "Read " + image.width + "x" + image.height + "x" + image.numberOfChannels + ": " + fileState( path ) );
      return image;
   }
   finally
   {
      f.close();
   }
}

function tempBase()
{
   return File.systemTempDirectory + "/GraXpertPanel_" + Date.now() + "_" + Math.floor( Math.random() * 1e9 );
}

function removeFiles( paths )
{
   for ( let path of paths )
      if ( File.exists( path ) )
         try
         {
            File.remove( path );
         }
         catch ( e )
         {
            console.warningln( TITLE + ": cannot remove temporary file " + path + ": " + e.message );
         }
}

function safeId( view )
{
   return view.fullId.replace( /[^A-Za-z0-9_]+/g, "_" );
}

function newWindow( image, id, source )
{
   let w = new ImageWindow( image.width, image.height, image.numberOfChannels, 32, true, image.isColor, id );
   let v = w.mainView;
   v.beginProcess( UndoFlag.NoSwapFile );
   v.image.assign( image );
   v.endProcess();
   let sw = source.window;
   v.stf = sw.mainView.stf;
   // Header and WCS are only valid for unchanged geometry.
   if ( sw.mainView.image.width == image.width && sw.mainView.image.height == image.height )
   {
      w.keywords = sw.keywords;
      if ( sw.hasAstrometricSolution )
         w.copyAstrometricSolution( sw );
   }
   w.show();
   return w;
}

// The view is modified only after every step has succeeded, as one undo step.
function processView( p, view, interactive )
{
   beginAction( p );
   let extract = p.sampleFree || p.aiExtraction;
   if ( !extract && !p.denoise )
      throw new UsageError( "Enable at least one of the three operations." );
   let img = view.image;
   debug( "Target " + view.fullId + ": " + img.width + "x" + img.height + "x" + img.numberOfChannels + ", " +
          img.bitsPerSample + " bit" + ( img.isReal ? " float" : "" ) );
   debug( "Parameters: " + JSON.stringify( p ) );
   let bgeModel = p.aiExtraction ? resolveModel( BGE_MODELS, p.bgeModel, interactive ) : "";
   let dnModel = p.denoise ? resolveModel( DENOISE_MODELS, p.denoiseModel, interactive ) : "";

   let base = tempBase();
   let input = base + "_in.xisf", bge = base + "_bge", dn = base + "_dn";
   let result = null, background = null;
   try
   {
      writeXisf( view.image, input );
      let last = input;
      if ( extract )
      {
         console.writeln( TITLE + ": " + ( p.sampleFree ? "sample-free" : "AI" ) + " background extraction..." );
         runGraXpert( p, backgroundArgs( p, bgeModel ), last, bge, p.aiExtraction );
         last = bge + ".xisf";
      }
      if ( p.denoise )
      {
         console.writeln( TITLE + ": AI denoising..." );
         runGraXpert( p, denoiseArgs( p, dnModel, p.strength ), last, dn, true );
         last = dn + ".xisf";
      }
      result = readXisf( last );
      if ( result.width != view.image.width || result.height != view.image.height ||
           result.numberOfChannels != view.image.numberOfChannels )
         throw new Error( "GraXpert returned an image with a different geometry." );
      if ( extract && p.showBackground )
         background = readXisf( bge + "_background.xisf" );

      if ( p.replaceImage )
      {
         view.beginProcess();
         view.image.apply( result ); // keeps the sample format of the target
         view.endProcess();
      }
      else
         newWindow( result, safeId( view ) + "_GraXpert", view );
      if ( background )
         newWindow( background, safeId( view ) + "_background", view );
      console.noteln( TITLE + ": done on " + view.fullId );
   }
   finally
   {
      if ( result )
         result.free();
      if ( background )
         background.free();
      removeFiles( [ input, bge + ".xisf", bge + "_background.xisf", dn + ".xisf" ] );
   }
}

// One AI run on a crop; the strength is then blended locally.
class DenoisePreview
{
   constructor()
   {
      this.original = this.difference = this.window = null;
   }

   open( p, view )
   {
      this.close();
      let model = resolveModel( DENOISE_MODELS, p.denoiseModel, true );
      let src = view.image;
      let w = Math.min( 512, src.width ), h = Math.min( 512, src.height );
      let x = Math.floor( ( src.width - w ) / 2 ), y = Math.floor( ( src.height - h ) / 2 );
      let crop = new Image( w, h, src.numberOfChannels, src.colorSpace, 32, PixelSampleType.Float );
      crop.apply( src, ImageOp.Mov, new Point( 0, 0 ), 0, new Rect( x, y, x + w, y + h ) );
      let base = tempBase(), input = base + "_in.xisf", output = base + "_dn";
      try
      {
         writeXisf( crop, input );
         runGraXpert( p, denoiseArgs( p, model, 1 ), input, output, true );
         this.difference = readXisf( output + ".xisf" );
         this.difference.apply( crop, ImageOp.Sub );
         this.original = crop;
         this.window = newWindow( crop, "GraXpert_preview", view );
         this.update( p.strength );
      }
      finally
      {
         removeFiles( [ input, output + ".xisf" ] );
      }
   }

   update( strength )
   {
      if ( !this.window || this.window.isNull )
         return;
      let t = new Image( this.difference );
      t.apply( strength, ImageOp.Mul );
      t.apply( this.original, ImageOp.Add );
      let v = this.window.mainView;
      v.beginProcess( UndoFlag.NoSwapFile );
      v.image.assign( t );
      v.endProcess();
      t.free();
   }

   close()
   {
      if ( this.window && !this.window.isNull )
         this.window.forceClose();
      if ( this.original )
         this.original.free();
      if ( this.difference )
         this.difference.free();
      this.original = this.difference = this.window = null;
   }
}

function evaluateNoise( view )
{
   let image = new Image( view.image ); // selections are changed below
   try
   {
      console.noteln( "Noise evaluation: " + view.fullId );
      for ( let c = 0; c < image.numberOfChannels; ++c )
      {
         image.selectedChannel = c;
         let a = null;
         for ( let n = 4; n >= 2; --n )
         {
            a = image.noiseMRS( n );
            if ( a[1] >= 0.01 * image.width * image.height )
               break;
            a = null;
         }
         if ( !a )
            a = image.noiseKSigma();
         console.writeln( "  channel " + c + ": sigma = " + a[0].toExponential( 4 ) );
      }
   }
   finally
   {
      image.free();
   }
}

// ----------------------------------------------------------------------------
// GraXpert user interface

function launchApp( file )
{
   let exe = executable();
   let ok;
   if ( PLATFORM == "macOS" )
   {
      let args = [ "-n", "-a", exe.replace( /\/Contents\/MacOS\/[^\/]+$/, "" ) ];
      if ( file )
         args.push( "--args", file );
      ok = runProcess( "/usr/bin/open", args, false ).ok;
   }
   else
   {
      // startDetached() returns zero, and does not throw, on failure.
      let c = command( exe, file ? [ file ] : [] );
      debug( "Launch: " + quoteArgs( [ c.program ].concat( c.args ) ) );
      ok = ExternalProcess.startDetached( c.program, c.args ) != 0;
      debug( "Launch " + ( ok ? "succeeded" : "failed" ) );
   }
   if ( !ok )
      throw new Error( "Cannot launch GraXpert: " + exe );
}

function exportView( view )
{
   if ( !File.directoryExists( GX_EXCHANGE ) )
      File.createDirectory( GX_EXCHANGE );
   let path = GX_EXCHANGE + "/" + safeId( view ) + "_" + Date.now() + ".xisf";
   writeXisf( view.image, path );
   Settings.write( GX_SETTINGS + "lastExport", DataType.String, path );
   console.noteln( "Exported " + path );
   launchApp( path );
}

function importResults( view )
{
   let last = Settings.read( GX_SETTINGS + "lastExport", DataType.String );
   if ( !Settings.lastReadOK || !File.exists( last ) )
      throw new UsageError( "Export an image first." );
   let since = new FileInfo( last ).lastModified.getTime();
   debug( "Looking for results in " + GX_EXCHANGE + " newer than " + last );
   let count = 0;
   let ff = new FileFind;
   if ( ff.begin( GX_EXCHANGE + "/*" ) )
      do
      {
         let path = GX_EXCHANGE + "/" + ff.name;
         if ( ff.isFile && path != last )
            debug( "  " + ff.name + ( ff.lastModified.getTime() > since ? "  [new]" : "  [older]" ) );
         if ( ff.isFile && path != last && /\.(xisf|fits?|tiff?)$/i.test( ff.name ) && ff.lastModified.getTime() > since )
            for ( let w of ImageWindow.open( path, ff.name.replace( /\.[^.]+$/, "" ).replace( /[^A-Za-z0-9_]+/g, "_" ).replace( /^(\d)/, "_$1" ) ) )
            {
               w.mainView.stf = view.window.mainView.stf;
               w.show();
               ++count;
            }
      }
      while ( ff.next() );
   if ( count == 0 )
      throw new UsageError( "No new result in " + GX_EXCHANGE + ". Save it there from GraXpert first." );
}

// ----------------------------------------------------------------------------
// Dialog

class PanelDialog extends Dialog
{
   constructor( p )
   {
      super();
      this.p = p;
      this.request = null;
      this.numeric = {};
      this.checks = {};
      this.bars = {};
      this.combos = {};
      this.preview = new DenoisePreview;
      this.busy = false;
      this.windowTitle = TITLE;
      this.labelWidth = this.font.width( "Down sample:" ) + 6;
      this.editWidth = this.font.width( "00.000" );

      this.sizer = new VerticalSizer;
      this.sizer.margin = 8;
      this.sizer.spacing = 4;

      this.viewList = new ViewList( this );
      this.viewList.getAll();
      let active = ImageWindow.activeWindow;
      if ( !active.isNull )
         this.viewList.currentView = active.currentView;
      this.sizer.add( this.labelled( this, "Target:", this.viewList, true ) );

      this.section( "Sample-Free Background Extraction", "sampleFree", s => [
         this.slider( s, "scale", "Scale:", "Size of the structures treated as background. Higher values give a broader model." ),
         this.slider( s, "smoothness", "Smoothing:", "Final smoothing of the background model." ),
         this.checkRow( s, "protect", "Structure protection" ),
         this.slider( s, "threshold", "Threshold:", "Lower values protect fainter structures." ),
         this.slider( s, "amount", "Amount:", "How far protection extends around detected structures." ),
         this.checkRow( s, "simplified", "Simplified model" ),
         this.slider( s, "degree", "Polynomial:", "Degree of the simplified polynomial model." ),
         this.slider( s, "downsample", "Down sample:", "1, 2, 4 or 8." ) ] );

      this.section( "AI Background Extraction", "aiExtraction", s => [
         this.slider( s, "aiSmoothing", "Smoothing:", "Smoothing of the AI background model." ),
         this.modelRow( s, "bgeModel", BGE_MODELS ) ] );

      this.section( "AI Denoising", "denoise", s => {
         let rows = [ this.slider( s, "strength", "Strength:", "0 is the original image, 1 is the full AI result." ) ];
         let r = this.modelRow( s, "denoiseModel", DENOISE_MODELS );
         r.add( this.tool( s, ":/icons/statistics.png", "Print a noise estimate of the target to the console.",
                           () => evaluateNoise( this.target() ) ) );
         r.add( this.text( s, "Noise evaluation" ) );
         rows.push( r );
         return rows;
      } );

      this.section( "User Interface", null, s => {
         let r = new HorizontalSizer;
         r.spacing = 4;
         let item = ( icon, name, tip, action ) => {
            r.add( this.tool( s, icon, tip, action ) );
            r.add( this.text( s, name ) );
            r.addStretch();
         };
         item( ":/icons/document-export.png", "Export", "Save the target to ~/GraXpertPanel and open it in GraXpert.",
               () => exportView( this.target() ) );
         item( ":/icons/application.png", "Launch", "Open the GraXpert application.", () => launchApp() );
         item( ":/icons/document-import.png", "Import", "Open results saved to ~/GraXpertPanel since the last export.",
               () => importResults( this.target() ) );
         r.add( this.tool( s, ":/icons/info.png", "About this script and the installed models.", () => this.about() ) );
         return [ r ];
      } );

      this.section( "Global Parameters", null, s => {
         this.correction = new ComboBox( s );
         this.correction.addItem( "Subtraction" );
         this.correction.addItem( "Division" );
         this.correction.onItemSelected = i => { p.division = i == 1; };
         let a = this.labelled( s, "Correction:", this.correction );
         a.addStretch();
         a.add( this.check( s, "showBackground", "Show background" ) );

         let b = new HorizontalSizer;
         b.addSpacing( 8 );
         b.add( this.check( s, "replaceImage", "Replace image" ) );
         b.addStretch();
         let logs = this.check( s, "showLogs", "Show logs" );
         logs.toolTip = "Print GraXpert's output and a step-by-step trace of the panel to the console. " +
                        "Turn this on when reporting a problem.";
         b.add( logs );

         let c = new HorizontalSizer;
         c.addSpacing( 8 );
         c.add( this.check( s, "disableGPU", "Disable GPU acceleration" ) );
         c.addStretch();
         this.customPath = new CheckBox( s );
         this.customPath.text = "Custom app. path";
         this.customPath.toolTip = "Stored on this computer only, never in process icons.";
         this.customPath.checked = customExecutable() != "";
         this.customPath.onCheck = on => this.guard( () => this.selectPath( on ) );
         c.add( this.customPath );

         return [ a, b, c, this.slider( s, "batchSize", "Batch size:", "Tiles denoised in parallel. High values need more memory." ) ];
      } );

      this.sizer.addSpacing( 4 );
      this.sizer.add( this.bottomBar() );

      this.onClose = () => {
         if ( this.busy )
            return false;
         this.preview.close();
         return true;
      };

      this.refresh();
      this.setScaledMinWidth( 400 );
      this.adjustToContents();
      this.userResizable = false;
   }

   text( parent, s )
   {
      let l = new Label( parent );
      l.text = s;
      l.textAlignment = TextAlignment.Left | TextAlignment.VertCenter;
      return l;
   }

   labelled( parent, s, control, expand )
   {
      let r = new HorizontalSizer;
      r.spacing = 4;
      let l = this.text( parent, s );
      l.textAlignment = TextAlignment.Right | TextAlignment.VertCenter;
      l.setFixedWidth( this.labelWidth );
      r.add( l );
      if ( expand )
         r.add( control, 100 );
      else
         r.add( control );
      return r;
   }

   tool( parent, icon, tip, action )
   {
      let b = new ToolButton( parent );
      b.icon = this.scaledResource( icon );
      b.setScaledFixedSize( 22, 22 );
      b.toolTip = tip;
      if ( action )
         b.onClick = () => this.guard( action );
      return b;
   }

   check( parent, key, s )
   {
      let c = new CheckBox( parent );
      c.text = s;
      c.onCheck = on => { this.p[key] = on; };
      this.checks[key] = c;
      return c;
   }

   checkRow( parent, key, s )
   {
      let r = new HorizontalSizer;
      r.addSpacing( 8 );
      r.add( this.check( parent, key, s ) );
      r.addStretch();
      return r;
   }

   slider( parent, key, s, tip )
   {
      let [ def, lo, hi, digits ] = NUMBERS[key];
      let n = new NumericControl( parent );
      n.label.text = s;
      n.label.textAlignment = TextAlignment.Right | TextAlignment.VertCenter;
      n.label.setFixedWidth( this.labelWidth );
      n.setReal( digits > 0 );
      n.setRange( lo, hi );
      if ( digits > 0 )
      {
         n.setPrecision( digits );
         n.enableFixedPrecision( true );
      }
      n.slider.setRange( 0, digits > 0 ? Math.round( ( hi - lo ) * Math.pow( 10, digits ) ) : hi - lo );
      n.slider.setScaledMinWidth( 170 );
      n.autoEditWidth = false;
      n.edit.setFixedWidth( this.editWidth );
      n.toolTip = tip;
      let changed = v => {
         if ( key == "downsample" )
            n.setValue( v = nearestDownsample( v ) );
         this.p[key] = v;
         if ( key == "strength" )
            this.preview.update( v );
      };
      n.onValueUpdated = changed;
      this.numeric[key] = n;

      let r = new HorizontalSizer;
      r.spacing = 4;
      r.add( n, 100 );
      r.add( this.tool( parent, ":/icons/clear-inverted.png", "Reset to " + def + ".", () => {
         n.setValue( def );
         changed( def );
      } ) );
      return r;
   }

   modelRow( parent, key, kind )
   {
      let items = [ LATEST ].concat( installedModels( kind ) );
      let c = new ComboBox( parent );
      for ( let i of items )
         c.addItem( i );
      c.toolTip = "Latest is the newest installed model.";
      c.onItemSelected = i => { this.p[key] = items[i]; };
      this.combos[key] = { control: c, items: items };
      let r = this.labelled( parent, "AI model:", c );
      r.addStretch();
      return r;
   }

   section( title, key, build )
   {
      let bar = new SectionBar( this, title );
      let body = new Control( this );
      body.sizer = new VerticalSizer;
      body.sizer.spacing = 4;
      for ( let row of build( body ) )
         body.sizer.add( row );
      bar.setSection( body );
      if ( key )
      {
         bar.enableCheckBox();
         bar.onCheckSection = sender => {
            this.p[key] = sender.isChecked();
            // Only one background extraction method at a time.
            if ( this.p[key] && key == "sampleFree" )
               this.p.aiExtraction = false;
            if ( this.p[key] && key == "aiExtraction" )
               this.p.sampleFree = false;
            this.refresh();
         };
         this.bars[key] = { bar: bar, body: body };
      }
      this.sizer.add( bar );
      this.sizer.add( body );
   }

   bottomBar()
   {
      let r = new HorizontalSizer;
      r.spacing = 6;

      let instance = this.tool( this, ":/process-interface/new-instance.png",
                                "Drag onto an image to run, or onto the workspace to create a process icon." );
      instance.onMousePress = () => {
         parametersToInstance( this.p );
         instance.pushed = false;
         this.newInstance();
      };
      r.add( instance );
      r.add( this.tool( this, ":/process-interface/apply.png", "Apply to the target and close the panel.", () => {
         let view = this.target();
         if ( !this.p.sampleFree && !this.p.aiExtraction && !this.p.denoise )
            throw new UsageError( "Enable at least one of the three operations." );
         this.preview.close();
         this.request = view;
         this.ok();
      } ) );
      r.add( this.tool( this, ":/process-interface/real-time.png", "Denoising preview on a 512 px centre crop.", () => {
         if ( !this.p.denoise )
            throw new UsageError( "The preview is available for AI Denoising only. Enable that section first." );
         this.preview.open( this.p, this.target() );
      } ) );
      r.addStretch();
      r.add( this.tool( this, ":/process-interface/browse-documentation.png", "Help.", () => this.help() ) );
      r.add( this.tool( this, ":/process-interface/reset.png", "Reset all parameters.", () => {
         Object.assign( this.p, sanitize( {} ) );
         this.refresh();
      } ) );
      return r;
   }

   refresh()
   {
      let p = this.p;
      for ( let k in this.numeric )
         this.numeric[k].setValue( p[k] );
      for ( let k in this.checks )
         this.checks[k].checked = p[k];
      for ( let k in this.bars )
      {
         this.bars[k].bar.checkBox.checked = p[k];
         this.bars[k].body.enabled = p[k];
      }
      for ( let k in this.combos )
      {
         let i = this.combos[k].items.indexOf( p[k] );
         if ( i < 0 )
         {
            i = 0;
            p[k] = LATEST;
         }
         this.combos[k].control.currentItem = i;
      }
      this.correction.currentItem = p.division ? 1 : 0;
   }

   target()
   {
      let v = this.viewList.currentView;
      if ( !v || v.isNull )
         throw new UsageError( "Select a target image." );
      return v;
   }

   guard( action )
   {
      if ( this.busy )
         return;
      this.busy = true;
      try
      {
         beginAction( this.p );
         action();
      }
      catch ( e )
      {
         reportError( e );
         if ( !( e instanceof AbortError ) )
            new MessageBox( e.message, TITLE, StdIcon.Error, StdButton.Ok ).execute();
      }
      finally
      {
         this.busy = false;
      }
   }

   selectPath( on )
   {
      if ( !on )
      {
         Settings.write( GX_SETTINGS + "executable", DataType.String, "" );
         return;
      }
      let path = "";
      let d = new OpenFileDialog;
      d.caption = { macOS: "Select GraXpert.app", Windows: "Select GraXpert.exe", Linux: "Select the GraXpert program" }[PLATFORM];
      d.initialPath = { macOS: "/Applications", Windows: "C:/Program Files", Linux: HOME }[PLATFORM];
      if ( PLATFORM == "Windows" )
         d.filters = [ [ "Programs", "*.exe" ], [ "All files", "*" ] ];
      if ( d.execute() )
      {
         path = String( d.fileName ).replace( /\\/g, "/" ).replace( /\/+$/, "" );
         if ( PLATFORM == "macOS" && /\.app$/i.test( path ) )
            path += "/Contents/MacOS/GraXpert";
         if ( !isGraXpertPath( path ) || !File.exists( path ) )
         {
            this.customPath.checked = false;
            throw new Error( "This is not a GraXpert application: " + path );
         }
      }
      this.customPath.checked = path != "";
      Settings.write( GX_SETTINGS + "executable", DataType.String, path );
   }

   about()
   {
      new MessageBox( TITLE + " " + VERSION + "\n\n" +
                      "Application: " + ( customExecutable() || GX_DEFAULT_EXE ) + "\n" +
                      "Background models: " + ( installedModels( BGE_MODELS ).join( ", " ) || "none" ) + "\n" +
                      "Denoising models: " + ( installedModels( DENOISE_MODELS ).join( ", " ) || "none" ) + "\n\n" +
                      "Based in part on GraXpertLocal by Dinko Korunic (MIT).",
                      TITLE, StdIcon.Information, StdButton.Ok ).execute();
   }

   help()
   {
      new MessageBox( "Triangle: drag onto an image, or onto the workspace for a process icon.\n" +
                      "Square: apply to the target. The panel closes so that Undo and Abort work.\n" +
                      "Circle: denoising preview.\n\n" +
                      "Only one background method runs at a time; denoising runs after it. " +
                      "Masks are ignored.",
                      TITLE, StdIcon.Information, StdButton.Ok ).execute();
   }
}

// ----------------------------------------------------------------------------

function main()
{
   // Icon dropped on a view or used in a container: no dialog. Errors propagate.
   if ( Parameters.isViewTarget )
   {
      try
      {
         processView( parametersFromInstance(), Parameters.targetView, false );
      }
      catch ( e )
      {
         reportError( e );
         throw e;
      }
      return;
   }

   let p = Parameters.isGlobalTarget ? parametersFromInstance() : loadSettings();
   let dialog = new PanelDialog( p );
   dialog.execute();
   dialog.preview.close();
   saveSettings( p );
   if ( !dialog.request )
      return;

   console.show();
   try
   {
      processView( p, dialog.request, true );
   }
   catch ( e )
   {
      reportError( e );
      if ( !( e instanceof AbortError ) )
         new MessageBox( e.message, TITLE, StdIcon.Error, StdButton.Ok ).execute();
   }
}

#ifndef GXP_NO_MAIN
main();
#endif
