using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;

internal static class NativeWindows
{
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    internal static void EnableDpi() => SetProcessDPIAware();

    internal static JsonObject EncodeScreenshot(byte[] bytes, int width, int height, int x = 0, int y = 0)
    {
        using var png = new MemoryStream(); png.Write(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 });
        var header = new byte[13]; Put(header, 0, (uint)width); Put(header, 4, (uint)height); header[8] = 8; header[9] = 2; Chunk(png, "IHDR", header);
        using var compressed = new MemoryStream();
        using (var zlib = new ZLibStream(compressed, CompressionLevel.Fastest, true))
        {
            var row = new byte[checked(width * 3 + 1)];
            for (var line = 0; line < height; line++) { for (var column = 0; column < width; column++) { var offset = (line * width + column) * 4; row[1 + column * 3] = bytes[offset + 2]; row[2 + column * 3] = bytes[offset + 1]; row[3 + column * 3] = bytes[offset]; } zlib.Write(row); }
        }
        Chunk(png, "IDAT", compressed.ToArray()); Chunk(png, "IEND", Array.Empty<byte>());
        if (png.Length > 8 * 1024 * 1024) throw new Exception("Снимок превышает предел передачи 8 МБ");
        return new JsonObject { ["data"] = Convert.ToBase64String(png.ToArray()), ["mimeType"] = "image/png", ["width"] = width, ["height"] = height, ["x"] = x, ["y"] = y };
    }
    private static void Put(byte[] target, int offset, uint value) { target[offset] = (byte)(value >> 24); target[offset + 1] = (byte)(value >> 16); target[offset + 2] = (byte)(value >> 8); target[offset + 3] = (byte)value; }
    private static void Chunk(Stream stream, string type, byte[] data)
    {
        var count = new byte[4]; Put(count, 0, (uint)data.Length); stream.Write(count); var tag = Encoding.ASCII.GetBytes(type); stream.Write(tag); stream.Write(data);
        uint crc = 0xffffffff;
        foreach (var value in tag.Concat(data)) { crc ^= value; for (var bit = 0; bit < 8; bit++) crc = (crc >> 1) ^ ((crc & 1) == 0 ? 0 : 0xedb88320); }
        Put(count, 0, crc ^ 0xffffffff); stream.Write(count);
    }
}
