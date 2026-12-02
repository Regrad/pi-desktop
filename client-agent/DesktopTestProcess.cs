using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal sealed class DesktopTestProcess : IDisposable
{
    private const uint DesktopAccess = 0xC3; // Read/write objects, create windows, enumerate.
    private readonly SafeFileHandle job;
    private readonly nint desktop;
    internal int Pid { get; }
    internal bool Visible { get; }

    internal DesktopTestProcess(string executable, string cwd, string[] arguments, bool visible)
    {
        Visible = visible;
        var name = "PiDesktopTest-" + Guid.NewGuid().ToString("N");
        job = CreateJobObjectW(0, null);
        if (job.IsInvalid) throw new Win32Exception();
        try
        {
            var limits = new JobLimits { Basic = new BasicLimits { Flags = 0x2000 } }; // Kill on close.
            if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf<JobLimits>())) throw new Win32Exception();
            if (!visible)
            {
                desktop = CreateDesktopW(name, 0, 0, 0, DesktopAccess, 0);
                if (desktop == 0) throw new Win32Exception();
            }
            var startup = new Startup { Size = Marshal.SizeOf<Startup>(), Desktop = visible ? null : name };
            var command = new StringBuilder(string.Join(" ", arguments.Prepend(executable).Select(Quote)));
            if (!CreateProcessW(executable, command, 0, 0, false, 0x08000004, 0, cwd, ref startup, out var info))
                throw new Win32Exception();
            try
            {
                if (!AssignProcessToJobObject(job, info.Process) || ResumeThread(info.Thread) == uint.MaxValue)
                {
                    var error = new Win32Exception();
                    TerminateProcess(info.Process, 1);
                    throw error;
                }
                Pid = info.Pid;
            }
            finally { CloseHandle(info.Thread); CloseHandle(info.Process); }
        }
        catch { Dispose(); throw; }
    }

    internal bool Running
    {
        get
        {
            if (!QueryInformationJobObject(job, 1, out var info, Marshal.SizeOf<JobAccounting>(), 0)) throw new Win32Exception();
            return info.ActiveProcesses > 0;
        }
    }

    internal T OnDesktop<T>(Func<nint, T> action)
    {
        T? result = default;
        Exception? error = null;
        // A fresh thread can enter this desktop without changing the app or the user's input desktop.
        var worker = new Thread(() =>
        {
            try
            {
                if (desktop != 0 && !SetThreadDesktop(desktop)) throw new Win32Exception();
                result = action(desktop == 0 ? GetThreadDesktop(GetCurrentThreadId()) : desktop);
            }
            catch (Exception failure) { error = failure; }
        }) { IsBackground = true };
        worker.Start();
        worker.Join();
        if (error is not null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(error).Throw();
        return result!;
    }

    internal bool OwnsProcess(int pid)
    {
        using var process = OpenProcess(0x1000, false, pid);
        return !process.IsInvalid && IsProcessInJob(process, job, out var member) && member;
    }

    internal unsafe (int Pid, string? Name)[] ListProcesses()
    {
        const int headerSize = 2 * sizeof(uint);
        const int errorMoreData = 234;
        var capacity = 16;
        while (true)
        {
            var buffer = new byte[checked(headerSize + capacity * IntPtr.Size)];
            fixed (byte* info = buffer)
            {
                var queried = QueryInformationJobObjectBuffer(job, 3, (nint)info, buffer.Length, 0);
                var error = Marshal.GetLastPInvokeError();
                if (!queried && error != errorMoreData) throw new Win32Exception(error);
                var counts = (uint*)info;
                if (queried && counts[0] == counts[1])
                {
                    var ids = new ReadOnlySpan<nuint>(info + headerSize, checked((int)counts[1])).ToArray();
                    return ids.Order().Select(id => (Pid: (int)id, Name: ProcessName((int)id))).ToArray();
                }
                capacity = Math.Max(checked(capacity * 2), checked((int)counts[0]));
            }
        }
    }

    private string? ProcessName(int pid)
    {
        using var process = OpenProcess(0x1000, false, pid);
        if (process.IsInvalid || !IsProcessInJob(process, job, out var member) || !member) return null;
        var path = new StringBuilder(1024);
        var length = path.Capacity;
        return QueryFullProcessImageNameW(process, 0, path, ref length) ? Path.GetFileName(path.ToString()) : null;
    }

    public void Dispose()
    {
        job.Dispose();
        if (desktop != 0) CloseDesktop(desktop);
    }

    internal static string Quote(string value)
    {
        if (value.Contains('\0')) throw new ArgumentException("Аргумент содержит нулевой символ.");
        var quoted = new StringBuilder("\"");
        var slashes = 0;
        foreach (var character in value)
        {
            if (character == '\\') { slashes++; continue; }
            quoted.Append('\\', character == '"' ? slashes * 2 + 1 : slashes);
            quoted.Append(character);
            slashes = 0;
        }
        return quoted.Append('\\', slashes * 2).Append('"').ToString();
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Startup
    {
        internal int Size;
        internal string? Reserved, Desktop, Title;
        internal int X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
        internal short Show, ReservedSize;
        internal nint ReservedPointer, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)] private struct ProcessInfo { internal nint Process, Thread; internal int Pid, ThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        internal long PerProcessTime, PerJobTime;
        internal uint Flags;
        internal nuint MinWorkingSet, MaxWorkingSet;
        internal uint ProcessLimit;
        internal nuint Affinity;
        internal uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits { internal BasicLimits Basic; internal ulong Read, Write, Other, ReadBytes, WriteBytes, OtherBytes; internal nuint Process, Job, PeakProcess, PeakJob; }
    [StructLayout(LayoutKind.Sequential)]
    private struct JobAccounting { internal long User, Kernel, PeriodUser, PeriodKernel; internal uint PageFaults, Processes, ActiveProcesses, Terminated; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern nint CreateDesktopW(string name, nint device, nint mode, uint flags, uint access, nint security);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(nint desktop);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetThreadDesktop(nint desktop);
    [DllImport("user32.dll")] private static extern nint GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool CreateProcessW(string application, StringBuilder command, nint processSecurity, nint threadSecurity, bool inherit, uint flags, nint env, string cwd, ref Startup startup, out ProcessInfo info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateJobObjectW(nint attrs, string? name);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref JobLimits value, int size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool QueryInformationJobObject(SafeFileHandle job, int type, out JobAccounting value, int size, nint returned);
    [DllImport("kernel32.dll", EntryPoint = "QueryInformationJobObject", SetLastError = true)] private static extern bool QueryInformationJobObjectBuffer(SafeFileHandle job, int type, nint value, int size, nint returned);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool AssignProcessToJobObject(SafeFileHandle job, nint process);
    [DllImport("kernel32.dll")] private static extern bool IsProcessInJob(SafeFileHandle process, SafeFileHandle job, out bool member);
    [DllImport("kernel32.dll")] private static extern SafeFileHandle OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageNameW(SafeFileHandle process, uint flags, StringBuilder path, ref int length);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint ResumeThread(nint thread);
    [DllImport("kernel32.dll")] private static extern bool TerminateProcess(nint process, uint code);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(nint handle);
}
