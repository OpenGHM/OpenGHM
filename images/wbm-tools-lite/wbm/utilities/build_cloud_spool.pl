#!/usr/bin/perl

#######################################################################
#
#	This code pre-builds remote cloud data files in the RIMS cloud spool area.
#
#	Written by Dr. A. Prusevich (alex.proussevitch@unh.edu)
#
#	September 2026
#		Modified-
#	Sep 2026	Nothing yet
#
#	Version:	26.9.0
#
#######################################################################

use strict;
use File::Basename;
use File::Path;
use FileHandle;
use Getopt::Long;
use Parallel::ForkManager;
use warnings;		### WSAG UNH module set
use RIMS qw/get_file_path spool_cloud_file/;
use RIMS::WBM qw/attrib/;
use RIMS::DataSet;

my $PATH = get_file_path();

STDOUT->autoflush(1);		# Disable buffering

#######################################################################
#############   Process and check command line inputs   ###############

my ($help,$verbose,$remove,$forks,$s_date,$e_date,$spool_dir,$MT_file, $nmg) = (
      0  ,   0    ,   0   ,   8  ,   ''  ,   ''  ,    ''    ,   ''   ,   0 );

					# Get command line options
usage() if !GetOptions(
	'h'=>\$help, 'v'=>\$verbose, 'rm'=>\$remove, 'f=i'=>\$forks, 'sd=s'=>\$s_date, 'ed=s'=>\$e_date,
	'spDir=s'=>\$spool_dir, 'mt=s'=>\$MT_file, 'nmg'=>\$nmg ) or $help;

my $dataID	= shift() or usage();

   $MT_file	= $$PATH{names_file} unless $MT_file;	# Custom_MT otherwise Global_MT

my $count_tot	= 0;
my $pm		= new Parallel::ForkManager($forks);	# Parallel Processing object
$pm->run_on_finish(sub{
  my ($pid,$exit_code,$ident,$exit_signal,$core_dump,$data) = @_;
  $count_tot   += $$data[0] if $data;
});

die "Start date is not in YYYY-MM-DD format\n"	if $s_date && $s_date !~ m/^\d{4}-\d{2}-\d{2}$/;
die "End   date is not in YYYY-MM-DD format\n"	if $e_date && $e_date !~ m/^\d{4}-\d{2}-\d{2}$/;

#######################################################################
##################     Read Input Data        #########################

		### Dataset
my $dataAtt	= attrib($dataID, $MT_file);
die "\n\nThis dataset ($$dataAtt{Code_Name}) is not a remote cloud data...\n\n"
	if $$dataAtt{File_Path} !~ m/https?:\//i;

  $$dataAtt{Start_Date} = $s_date if $s_date && $s_date ge $$dataAtt{Start_Date};
  $$dataAtt{End_Date}   = $e_date if $e_date && $e_date le $$dataAtt{End_Date};
my $dataSet	= new RIMS::DataSet($dataAtt);			# Create the dataSet object
   $spool_dir	= $$PATH{cloud_spool_dir} unless $spool_dir;
   $spool_dir  .= '/' if $spool_dir && $spool_dir !~ m/\/$/;	# Add closing slash to the path string
my $DtSrchOpt	= {YR_UP=>1} if $$dataAtt{Name} =~ m/Glacier (area|volume)/i;
		### Dataset dates
my $n_dates	= scalar(@{$dataSet->{dateList}});
my @date_groups	= $nmg ? map([$_],@{$dataSet->{dateList}}) : mDate_groups($dataSet->{dateList});

if ($verbose) {
  print "\nBuilding cloud spool files-\n";
  print   "Data ID Input:\t	$dataID\n";
  print   "Data ID:		$$dataAtt{Code_Name}\n";
  print   "Spool directory:	$spool_dir$$dataAtt{Code_Name}/\n\n";
}

#######################################################################
#############   Build Cloud Spool   ###################################

unless (-e $spool_dir) { mkpath($spool_dir,0,0775) or die "Cannot make directory...\n$spool_dir\n"; }
unlink <$spool_dir/*> if $remove;	### Remove destination files, if requested

foreach my $mGroup (@date_groups) {
  $pm->start and next;			### Run fork processes
  my $count = 0;
  foreach my $date (@$mGroup) {
    next if ($s_date &&  $date  lt $s_date) || ($e_date && $date gt $e_date);
    print "\r\tProgress: $date" if $verbose;

		### Build the spool
    my($http_in, $b)	= $dataSet->dateLayer($date);
    my $file_out	= spool_cloud_file($http_in, $dataAtt, $spool_dir);
    $count++;
  }
  $pm->finish(0,[$count]);
} $pm->wait_all_children;

#######################################################################
print $count_tot == $n_dates ? "\n\n   All Done!\n\n" :
	sprintf("\n\n   Incomplete ($count_tot out of $n_dates)\n\n") if $verbose;

exit;

#######################################################################
######################  Functions  ####################################

sub mDate_groups	# Groups of dates by each monthly TS
{
  my $dates = shift();
  my $mDate = '9999-99';
  my @groups;

  foreach my $date (@$dates) {
    my  $yyyy_mm = substr($date,0,7);
    if ($yyyy_mm ne $mDate) {
		push   @groups,     [$date];	$mDate = $yyyy_mm;
    } else {	push @{$groups[-1]}, $date; }
  }
  return @groups;
}

#######################################################################

sub usage

{
  my $app_name = basename($0);
  print <<EOF;

Usage:
	$app_name [-h] [-v] [-rm] [-sd YYYY-MM-DD] [-ed YYYY-MM-DD] [-f FORKS] [-nmg] [-spDir SPOOL_DIR] DATASET_ID

This code pre-builds remote cloud data files in the RIMS cloud spool area.

Options:

h	Display this help
v	Verbose mode
rm	Remove existing spool files
f	Number of forks to use. Default is $forks
nmg	Do not use monthly grouping of dates for the forks
sd	Start date for the time series. Default is first DS date
ed	End   date for the time series. Default is last  DS date
spDir	Spool directory for the output files. Default is one in RIMS.conf

Example:
$app_name -v -sd 2025-09-01 -ed 2025-09-30 merra2_t2m_d_orig

EOF
  exit;
}

#######################################################################
