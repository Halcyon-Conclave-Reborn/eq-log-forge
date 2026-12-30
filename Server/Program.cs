using ForgeServer;
using Microsoft.Azure.Functions.Worker.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

var builder = FunctionsApplication.CreateBuilder(args);
builder.ConfigureFunctionsWebApplication();
builder.Services.AddSingleton<Storage>();
builder.Services.AddSingleton<Limiter>();
// The storage SDK logs every request at Information; that's noise (and logging cost) here.
builder.Logging.AddFilter("Azure.Core", LogLevel.Warning);
builder.Build().Run();
