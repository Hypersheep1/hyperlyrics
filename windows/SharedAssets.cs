using System;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;

// Unpacks the optional independent external font aggregate ZIP archive
// using built-in .NET compression (zero tar.exe/xz/Node dependency; works on Windows 10 & 11).
// Build-time hashes live in generated ResourceArchive.cs; no proprietary font
// metadata is hardcoded in GPL source.
static class SharedAssets
{
    public static bool NeedsUnpack(string root)
    {
        if (String.IsNullOrEmpty(root)) return false;
        return !String.IsNullOrEmpty(ResourceArchive.FontsArchiveSha256) &&
            File.Exists(Path.Combine(root, ResourceArchive.FontsArchive));
    }

    static bool Matches(string file, string digest)
    {
        using (var input = File.OpenRead(file))
        using (var sha = SHA256.Create())
            return String.Equals(BitConverter.ToString(sha.ComputeHash(input)).Replace("-", ""), digest, StringComparison.OrdinalIgnoreCase);
    }

    static void ExtractZip(string archive, string staging)
    {
        string stagingPrefix = Path.GetFullPath(staging).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        using (var zip = ZipFile.OpenRead(archive))
        {
            foreach (var entry in zip.Entries)
            {
                if (String.IsNullOrEmpty(entry.Name)) continue;
                string target = Path.GetFullPath(Path.Combine(staging, entry.FullName));
                if (!target.StartsWith(stagingPrefix, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("资源压缩包路径无效。");
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                entry.ExtractToFile(target, true);
            }
        }
    }

    static void MoveVerifiedFile(string from, string to)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(to));
        if (File.Exists(to)) File.Replace(from, to, null);
        else File.Move(from, to);
    }

    public static void Ensure(string root)
    {
        if (!File.Exists(Path.Combine(root, "windows", "page-bundle.js")))
            throw new IOException("程序文件不完整（缺少 windows/page-bundle.js），请重新解压或安装完整包。");
        if (String.IsNullOrEmpty(ResourceArchive.FontsArchiveSha256)) return;
        string archive = Path.Combine(root, ResourceArchive.FontsArchive);
        if (!File.Exists(archive)) return;
        if (!Matches(archive, ResourceArchive.FontsArchiveSha256))
            throw new InvalidDataException("外部字体资源包校验失败。");
        string staging = Path.Combine(root, ".unpack-fn-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        try
        {
            ExtractZip(archive, staging);
            for (int i = 0; i < ResourceArchive.FontNames.Length; i++)
            {
                string rel = ResourceArchive.FontNames[i];
                string from = Path.Combine(staging, rel);
                var info = new FileInfo(from);
                if (!info.Exists || info.Length != ResourceArchive.FontSizes[i] || !Matches(from, ResourceArchive.FontSha256s[i]))
                    throw new InvalidDataException("外部字体校验失败：" + Path.GetFileName(rel));
            }
            for (int i = 0; i < ResourceArchive.FontNames.Length; i++)
            {
                string rel = ResourceArchive.FontNames[i];
                MoveVerifiedFile(Path.Combine(staging, rel), Path.Combine(root, rel));
            }
            File.Delete(archive);
        }
        finally
        {
            try { if (Directory.Exists(staging)) Directory.Delete(staging, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
