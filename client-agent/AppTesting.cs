using System.ComponentModel;
using System.Text;
using System.Text.Json.Nodes;

internal sealed class AppTesting : IDisposable
{
    private DesktopTestProcess? app;
    private readonly Lock appLock = new();
    private bool launched;
    private (string Id, DesktopTestWindow Window)? frame;
    private nint inputTarget;

    internal static async Task Run()
    {
        NativeWindows.EnableDpi();
        using var session = new AppTesting();
        using var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        using var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        var output = TextWriter.Synchronized(stdout);
        using var monitorCancellation = new CancellationTokenSource();
        var monitor = session.PublishProcesses(output, monitorCancellation.Token);
        CancellationTokenSource? cancellation = null;
        Task? pending = null;
        Task? preview = null;
        string? activeId = null;
        try
        {
            while (await input.ReadLineAsync() is { } line)
            {
                var request = JsonNode.Parse(line)?.AsObject() ?? throw new InvalidDataException();
                var id = request["id"]?.GetValue<string>() ?? throw new InvalidDataException();
                if (request["preview"]?.GetValue<bool>() == true)
                {
                    var maxSide = request["thumbnail"]?.GetValue<bool>() == true ? 384 : 1200;
                    if (preview is { IsCompleted: false })
                        output.WriteLine(new JsonObject { ["id"] = id, ["result"] = PreviewStatus("unavailable") }.ToJsonString());
                    else
                        preview = Task.Run(() => output.WriteLine(new JsonObject { ["id"] = id, ["result"] = session.Preview(maxSide) }.ToJsonString()));
                    continue;
                }
                if (request["cancel"]?.GetValue<bool>() == true)
                {
                    if (id == Volatile.Read(ref activeId)) cancellation?.Cancel();
                    continue;
                }
                if (Volatile.Read(ref activeId) is not null)
                {
                    output.WriteLine(new JsonObject { ["id"] = id, ["error"] = "Предыдущее действие ещё выполняется." }.ToJsonString());
                    continue;
                }
                cancellation?.Dispose();
                cancellation = new CancellationTokenSource();
                Volatile.Write(ref activeId, id);
                var token = cancellation.Token;
                pending = Task.Run(() => {
                    var response = new JsonObject { ["id"] = id };
                    try { response["result"] = session.Execute(request["args"]!.AsObject(), token); }
                    catch (Exception error) { response["error"] = error.Message; }
                    Volatile.Write(ref activeId, null);
                    output.WriteLine(response.ToJsonString());
                });
            }
        }
        finally
        {
            monitorCancellation.Cancel();
            cancellation?.Cancel();
            try
            {
                if (pending is not null) await pending;
                await monitor;
            }
            finally { cancellation?.Dispose(); }
        }
    }

    private static JsonObject PreviewStatus(string status) => new() { ["status"] = status };

    private JsonObject Preview(int maxSide)
    {
        DesktopTestProcess? current;
        lock (appLock) current = app;
        if (current is not { Visible: false }) return PreviewStatus("ended");
        try
        {
            return current.OnDesktop(desktop =>
            {
                var window = DesktopTestWindow.List(current, desktop).FirstOrDefault();
                if (window is null) return PreviewStatus(current.Running ? "waiting" : "ended");
                var screenshot = window.Screenshot(maxSide);
                return new JsonObject { ["status"] = "frame", ["data"] = screenshot["data"]!.DeepClone() };
            });
        }
        catch (Exception error) when (error is InvalidOperationException or Win32Exception)
        {
            return PreviewStatus("unavailable");
        }
    }

    private async Task PublishProcesses(TextWriter output, CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        string? previous = null;
        try
        {
            while (await timer.WaitForNextTickAsync(token))
            {
                lock (appLock)
                {
                    if (!launched) continue;
                    var processes = new JsonArray();
                    bool running;
                    try
                    {
                        running = app?.Running == true;
                        if (running && app is { Visible: false } current)
                            foreach (var (pid, name) in current.ListProcesses())
                                processes.Add((JsonNode)new JsonObject { ["pid"] = pid, ["name"] = name });
                    }
                    catch (Win32Exception) { continue; }
                    var message = new JsonObject { ["type"] = "processes", ["running"] = running, ["processes"] = processes }.ToJsonString();
                    if (message == previous) continue;
                    output.WriteLine(message);
                    previous = message;
                }
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
    }

    private JsonObject Execute(JsonObject args, CancellationToken token)
    {
        string Text(string name) => args[name]?.GetValue<string>() ?? "";
        var action = Text("action");
        token.ThrowIfCancellationRequested();
        if (app is { Running: false }) Dispose();
        if (action == "state" && app is null) return new JsonObject { ["running"] = false };
        if (action == "stop") { Dispose(); return new JsonObject { ["running"] = false }; }
        if (action == "launch")
        {
            if (app is not null) throw new InvalidOperationException("Сначала завершите приложение, запущенное в этом чате.");
            var executable = Executable(Text("executable"));
            var cwd = string.IsNullOrEmpty(Text("cwd")) ? Path.GetDirectoryName(executable)! : LocalPath(Text("cwd"));
            var arguments = (args["arguments"] as JsonArray)?.Select(arg => arg!.GetValue<string>()).ToArray() ?? [];
            if (arguments.Length > 64 || arguments.Any(arg => arg.Length > 4096) || arguments.Sum(arg => arg.Length) > 16000)
                throw new ArgumentException("Слишком длинная командная строка.");
            var mode = Text("mode");
            if (mode is not ("" or "background" or "visible")) throw new ArgumentException("Неизвестный режим запуска.");
            var process = new DesktopTestProcess(executable, cwd, arguments, mode == "visible");
            lock (appLock)
            {
                app = process;
                launched = true;
            }
            if (token.IsCancellationRequested) { Dispose(); token.ThrowIfCancellationRequested(); }
            return new JsonObject { ["running"] = process.Running, ["pid"] = process.Pid, ["mode"] = Mode(process) };
        }

        var current = app ?? throw new InvalidOperationException("Сначала запустите приложение в этом чате.");
        var selected = Text("windowId");
        return current.OnDesktop(desktop =>
        {
            var windows = DesktopTestWindow.List(current, desktop);
            if (action == "state")
            {
                var items = new JsonArray();
                foreach (var item in windows) items.Add((JsonNode)item.Describe());
                return new JsonObject { ["running"] = current.Running, ["pid"] = current.Pid, ["mode"] = Mode(current), ["windows"] = items };
            }
            if (action is "click" or "move" or "scroll")
            {
                var last = frame;
                if (last is null || last.Value.Id != Text("frameId") || !windows.Contains(last.Value.Window))
                    throw new InvalidOperationException("Нужен новый снимок окна и его frameId.");
                var window = last.Value.Window;
                int x = args["x"]?.GetValue<int>() ?? -1, y = args["y"]?.GetValue<int>() ?? -1;
                if (x < 0 || y < 0 || x >= window.Width || y >= window.Height)
                    throw new ArgumentOutOfRangeException(nameof(args), "Координаты вне окна.");
                var target = window.Pointer(action, x, y, Text("button") == "right", args["delta"]?.GetValue<int>() ?? 0);
                if (action == "click") inputTarget = target;
                return new JsonObject { ["queued"] = true };
            }
            var chosen = selected.Length == 0 ? windows.FirstOrDefault() : windows.FirstOrDefault(window => window.Id == selected);
            if (chosen is null) throw StaleWindow();
            switch (action)
            {
                case "screenshot":
                    var image = chosen.Screenshot();
                    var id = Guid.NewGuid().ToString();
                    frame = (id, chosen);
                    image["frameId"] = id;
                    image["windowId"] = chosen.Id;
                    return image;
                case "text":
                    chosen.Text(inputTarget, Text("text"));
                    break;
                case "key":
                    chosen.Key(inputTarget, Text("key"));
                    break;
                default: throw new ArgumentException("Неизвестное действие тестового рабочего стола.");
            }
            return new JsonObject { ["queued"] = true };
        });
    }

    private static Exception StaleWindow() => new InvalidOperationException("Окно приложения ещё не готово или уже закрыто. Проверьте state.");
    private static string Mode(DesktopTestProcess process) => process.Visible ? "visible" : "background";
    private static string LocalPath(string value)
    {
        if (value.Length > 1024 || value.Length < 3 || !char.IsAsciiLetter(value[0]) ||
            value[1] != ':' || value[2] is not ('\\' or '/') || value.AsSpan(2).Contains(':'))
            throw new ArgumentException("Укажите абсолютный локальный путь.");
        return Path.GetFullPath(value);
    }

    private static string Executable(string input)
    {
        var path = LocalPath(input);
        if (!Path.GetExtension(path).Equals(".exe", StringComparison.OrdinalIgnoreCase) || !File.Exists(path))
            throw new FileNotFoundException("Исполняемый файл .exe не найден.", path);
        return path;
    }

    public void Dispose()
    {
        lock (appLock)
        {
            app?.Dispose();
            app = null;
        }
        frame = null;
        inputTarget = 0;
    }
}
