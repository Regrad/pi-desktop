using System.Diagnostics;
using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

internal static class AppTesting
{
    private static readonly SemaphoreSlim Serial = new(1, 1);
    private static Process? running;
    private static string? owner;
    private static (string Id, NativeWindows.AppArea Area)? frame;

    internal static async Task<JsonObject> Execute(JsonObject args, CancellationToken token)
    {
        string Text(string name) => args[name]?.GetValue<string>() ?? "";
        var host = Text("hostName").Split('.')[0];
        if (string.IsNullOrWhiteSpace(host) || host.Equals(Environment.MachineName, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Фоновый запуск требует отдельного тестового компьютера.");
        var conversation = Text("owner");
        if (!Guid.TryParse(conversation, out _)) throw new ArgumentException("Неверный идентификатор чата.");
        await Serial.WaitAsync(token);
        try
        {
            token.ThrowIfCancellationRequested();
            if (running?.HasExited == true) Clear();
            var action = Text("action");
            if (action == "state" && (running is null || owner != conversation))
                return new JsonObject { ["running"] = false, ["busy"] = running is not null };
            if (action == "launch")
            {
                if (running is not null) throw new InvalidOperationException("На тестовом компьютере уже запущено приложение.");
                var executable = Executable(Text("executable"));
                var cwd = string.IsNullOrEmpty(Text("cwd")) ? Path.GetDirectoryName(executable)! : LocalPath(Text("cwd"));
                if (!Directory.Exists(cwd)) throw new DirectoryNotFoundException(cwd);
                var info = new ProcessStartInfo(executable) { WorkingDirectory = cwd, UseShellExecute = false, CreateNoWindow = true };
                if (args["arguments"] is JsonArray arguments)
                {
                    if (arguments.Count > 64) throw new ArgumentException("Слишком много аргументов.");
                    foreach (var item in arguments)
                    {
                        var value = item?.GetValue<string>() ?? "";
                        if (value.Length > 4096 || value.Contains('\0')) throw new ArgumentException("Неверный аргумент запуска.");
                        info.ArgumentList.Add(value);
                    }
                }
                running = Process.Start(info) ?? throw new InvalidOperationException("Windows не запустила приложение.");
                owner = conversation;
                if (token.IsCancellationRequested)
                {
                    Stop();
                    token.ThrowIfCancellationRequested();
                }
                return State(running);
            }
            if (running is not { } target || owner != conversation)
                throw new InvalidOperationException("Запустите приложение в этом чате.");
            if (action == "state") return State(target);
            if (action == "stop") { Stop(); return new JsonObject { ["running"] = false }; }
            if (action == "fps") return await Measure(target, Text("presentMonPath"), args["seconds"]?.GetValue<int>() ?? 5, token);

            var current = NativeWindows.ForegroundArea(target.Id);
            if (action == "focus")
                return new JsonObject { ["focused"] = current is not null || NativeWindows.FocusApplication(target.MainWindowHandle, target.Id) };
            if (current is not { } area) throw new InvalidOperationException("Окно приложения не активно в тестовой сессии. Попробуйте focus или откройте сессию для проверки.");
            if (action == "screenshot")
            {
                var image = NativeWindows.AppScreenshot(area);
                if (NativeWindows.ForegroundArea(target.Id) != area) throw new InvalidOperationException("Окно сменилось во время захвата.");
                var id = Guid.NewGuid().ToString();
                frame = (id, area);
                image["frameId"] = id;
                image.Remove("x");
                image.Remove("y");
                return image;
            }
            if (action is "click" or "move")
            {
                if (frame is not { } last || last.Id != Text("frameId") || last.Area != area)
                    throw new InvalidOperationException("Положение окна изменилось. Сделайте новый скриншот.");
                var x = args["x"] is JsonNode xNode ? checked((int)xNode.GetValue<double>()) : -1;
                var y = args["y"] is JsonNode yNode ? checked((int)yNode.GetValue<double>()) : -1;
                if (x < 0 || y < 0 || x >= area.Width || y >= area.Height) throw new ArgumentOutOfRangeException(nameof(args), "Координаты вне окна.");
                return NativeWindows.Computer(new JsonObject { ["action"] = action, ["x"] = area.X + x, ["y"] = area.Y + y, ["button"] = Text("button") });
            }
            if (action == "key") return NativeWindows.Computer(new JsonObject { ["action"] = action, ["key"] = Text("key") });
            if (action == "text") return NativeWindows.Computer(new JsonObject { ["action"] = action, ["text"] = Text("text") });
            if (action == "scroll") return NativeWindows.Computer(new JsonObject { ["action"] = action, ["delta"] = args["delta"]?.DeepClone() });
            throw new ArgumentException("Неизвестное действие тестового компьютера.");
        }
        finally { Serial.Release(); }
    }

    private static JsonObject State(Process process)
    {
        process.Refresh();
        if (process.HasExited) return new JsonObject { ["running"] = false, ["pid"] = process.Id, ["exitCode"] = process.ExitCode };
        return new JsonObject {
            ["running"] = true, ["pid"] = process.Id, ["windowReady"] = process.MainWindowHandle != 0,
            ["focused"] = NativeWindows.ForegroundArea(process.Id) is not null,
        };
    }

    private static string LocalPath(string path)
    {
        if (path.Length > 1024 || !Regex.IsMatch(path, @"^[A-Za-z]:[\\/]") || path.AsSpan(2).Contains(':'))
            throw new ArgumentException("Нужен абсолютный путь на тестовом компьютере.");
        return Path.GetFullPath(path);
    }

    private static string Executable(string input)
    {
        var path = LocalPath(input);
        if (!Path.GetExtension(path).Equals(".exe", StringComparison.OrdinalIgnoreCase) || !File.Exists(path))
            throw new FileNotFoundException("Исполняемый файл .exe не найден на тестовом компьютере.", path);
        return path;
    }

    private static void Clear()
    {
        running?.Dispose();
        running = null;
        owner = null;
        frame = null;
    }

    private static void Stop()
    {
        try
        {
            if (running is { HasExited: false } process)
            {
                process.Kill(entireProcessTree: true);
                if (!process.WaitForExit(3000)) throw new TimeoutException("Приложение ещё завершает работу.");
            }
        }
        catch (InvalidOperationException) when (running?.HasExited == true) { }
        Clear();
    }

    internal static async Task Close()
    {
        await Serial.WaitAsync();
        try { Stop(); }
        finally { Serial.Release(); }
    }

    private static async Task<JsonObject> Measure(Process app, string path, int seconds, CancellationToken token)
    {
        if (seconds is < 2 or > 12) throw new ArgumentOutOfRangeException(nameof(seconds));
        if (string.IsNullOrEmpty(path)) throw new InvalidOperationException("Укажите путь к консольной версии PresentMon на тестовом компьютере.");
        var info = new ProcessStartInfo(Executable(path)) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
        };
        foreach (var arg in new[] { "--process_id", app.Id.ToString(CultureInfo.InvariantCulture), "--timed", seconds.ToString(CultureInfo.InvariantCulture),
            "--terminate_after_timed", "--output_stdout", "--no_console_stats" }) info.ArgumentList.Add(arg);
        using var sample = Process.Start(info) ?? throw new InvalidOperationException("Не удалось запустить PresentMon.");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(seconds + 8));
        var stdout = sample.StandardOutput.ReadToEndAsync(deadline.Token);
        var stderr = sample.StandardError.ReadToEndAsync(deadline.Token);
        try
        {
            await sample.WaitForExitAsync(deadline.Token);
            if (sample.ExitCode != 0) throw new InvalidOperationException("PresentMon завершился с ошибкой. " + (await stderr).Trim());
            return ParseFrames(await stdout, app.Id);
        }
        finally
        {
            if (!sample.HasExited) sample.Kill(entireProcessTree: true);
            try { await Task.WhenAll(stdout, stderr); } catch (OperationCanceledException) { }
        }
    }

    internal static JsonObject ParseFrames(string csv, int processId)
    {
        using var reader = new Microsoft.VisualBasic.FileIO.TextFieldParser(new StringReader(csv));
        reader.SetDelimiters(",");
        var header = reader.ReadFields() ?? [];
        int pidColumn = Array.IndexOf(header, "ProcessID"), swapColumn = Array.IndexOf(header, "SwapChainAddress"),
            frameColumn = Array.IndexOf(header, "MsBetweenPresents");
        if (pidColumn < 0 || swapColumn < 0 || frameColumn < 0) throw new InvalidOperationException("PresentMon не вернул данные о кадрах.");
        var groups = new Dictionary<string, List<double>>();
        while (!reader.EndOfData)
        {
            var fields = reader.ReadFields()!;
            if (fields.Length != header.Length || !int.TryParse(fields[pidColumn], out var pid) || pid != processId ||
                !double.TryParse(fields[frameColumn], NumberStyles.Float, CultureInfo.InvariantCulture, out var time) ||
                !double.IsFinite(time) || time <= 0) continue;
            if (!groups.TryGetValue(fields[swapColumn], out var list)) groups[fields[swapColumn]] = list = [];
            list.Add(time);
        }
        var frames = groups.Values.OrderByDescending(list => list.Count).FirstOrDefault();
        if (frames is null || frames.Count < 2) throw new InvalidOperationException("Приложение не передало достаточно кадров для замера FPS.");
        frames.Sort();
        return new JsonObject { ["metric"] = "presented", ["frames"] = frames.Count, ["swapChains"] = groups.Count,
            ["fps"] = Math.Round(1000 / frames.Average(), 2), ["p95FrameMs"] = Math.Round(frames[(int)Math.Ceiling(frames.Count * .95) - 1], 2) };
    }
}
