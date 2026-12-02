internal static class Program
{
    [STAThread]
    private static async Task<int> Main(string[] args)
    {
        if (args is not ["--app-testing"]) return 2;
        await AppTesting.Run();
        return 0;
    }
}
